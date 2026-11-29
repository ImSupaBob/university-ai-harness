import { z } from "zod";
import { id, type Account, type PendingApproval, type RunEvent, type RunStatus } from "../shared/contracts.js";
import { runAccess, teachingConfigAllowed, type Catalog, type Snapshot } from "./catalog.js";
import { audit, json, transaction, type Database, type Tx } from "./db.js";
import { HttpError, invalid, missing } from "./http-errors.js";
import type { ModelMessage, ToolCall } from "./providers.js";
import { workspaceTool } from "./workspace.js";

export type RunState = {
  messages: ModelMessage[];
  calls: ToolCall[];
  used: { tokens: number; promptTokens: number; modelCalls: number; toolCalls: number; activeMs: number };
  routeIndex: number;
  decision?: { id: string; fingerprint: string; outcome: "approved" | "denied" | "expired" };
  inFlight?: string;
};
export type Run = {
  id: string; conversation_id: string; owner_id: string; agent_id: string; version_id: string | null;
  preview: boolean; status: RunStatus; snapshot: Snapshot; state: RunState; pending: PendingApproval | null; reason: string | null;
};
export type Conversation = { id: string; agent_id: string; course_id: string | null; label: string; preview: boolean; updated_at: string };
const live = ["queued", "running", "waiting"];
const publicRun = "id,status,pending - 'signature' AS pending,reason,created_at,updated_at";

async function event(client: Tx, run: string, type: string, data: unknown = {}) {
  await client.query("INSERT INTO run_events(run_id,type,data) VALUES($1,$2,$3)", [run, type, json(data)]);
}

export class Runs {
  constructor(private db: Database, private catalog: Catalog) {}

  async conversations(user: Account, preview: boolean) {
    return (await this.db.query<Conversation>(
      "SELECT id,agent_id,course_id,label,preview,updated_at FROM conversations WHERE owner_id=$1 AND preview=$2 ORDER BY updated_at DESC LIMIT 100", [user.id, preview],
    )).rows;
  }

  async createConversation(user: Account, body: unknown) {
    const input = z.object({ agentId: id, courseId: id.nullish(), preview: z.boolean().default(false) }).parse(body);
    if (input.preview && input.courseId) throw invalid("Test conversations are separate from course conversations.");
    return transaction(this.db, async (client) => {
      if (!await this.catalog.canRun(user.id, input.agentId, input.preview, client, input.courseId)) throw missing("Agent unavailable.");
      const agent = await this.catalog.agent(input.agentId, client);
      let title = agent.draft.label;
      if (!input.preview) {
        const { rows: [published] } = await client.query<{ label: string }>("SELECT snapshot->'config'->>'label' AS label FROM agent_versions WHERE id=$1", [agent.published_id]);
        title = published.label;
      }
      const { rows: [conversation] } = await client.query<Conversation>(
        "INSERT INTO conversations(agent_id,owner_id,label,preview,course_id) VALUES($1,$2,$3,$4,$5) RETURNING id,agent_id,course_id,label,preview,updated_at",
        [agent.id, user.id, title, input.preview, input.courseId ?? null],
      );
      return conversation;
    });
  }

  async conversation(user: Account, conversation: string) {
    const { rows: [found] } = await this.db.query<Conversation & { courseTitle: string | null }>(
      `SELECT h.id,h.agent_id,h.course_id,h.label,h.preview,h.updated_at,c.title AS "courseTitle"
      FROM conversations h LEFT JOIN courses c ON c.id=h.course_id WHERE h.id=$1 AND h.owner_id=$2`, [id.parse(conversation), user.id],
    );
    if (!found) throw missing("Conversation not found.");
    const messages = await this.db.query("SELECT * FROM (SELECT id,role,content,created_at FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 200) tail ORDER BY id", [conversation]);
    const { rows: [run] } = await this.db.query("SELECT " + publicRun + " FROM runs WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 1", [conversation]);
    const { rows: [project] } = await this.db.query<{ tools: { key: string }[] | null; has_files: boolean }>(`
      SELECT CASE WHEN c.preview THEN a.draft->'tools' ELSE v.snapshot->'config'->'tools' END AS tools,
        EXISTS(SELECT 1 FROM workspaces w WHERE w.conversation_id=c.id AND jsonb_array_length(w.files)>0) AS has_files
      FROM conversations c JOIN agents a ON a.id=c.agent_id LEFT JOIN agent_versions v ON v.id=a.published_id
      WHERE c.id=$1`, [conversation]);
    return {
      ...found, messages: messages.rows, latestRun: run ?? null,
      canRun: await this.catalog.canContinue(found.id),
      workspaceEnabled: !!(project?.has_files || project?.tools?.some(({ key }) => workspaceTool(key))),
    };
  }

  async deleteConversation(user: Account, conversation: string) {
    return transaction(this.db, async (client) => {
      const found = await client.query("SELECT 1 FROM conversations WHERE id=$1 AND owner_id=$2 FOR UPDATE", [id.parse(conversation), user.id]);
      if (!found.rowCount) throw missing("Conversation not found.");
      const { rows } = await client.query<{ id: string }>("SELECT id FROM runs WHERE conversation_id=$1 AND status=ANY($2::text[])", [conversation, live]);
      await client.query("DELETE FROM conversations WHERE id=$1", [conversation]);
      return rows.map(({ id }) => id);
    });
  }

  async queue(user: Account, conversation: string, body: unknown) {
    const { text, requestId } = z.object({ text: z.string().trim().min(1).max(12000), requestId: id }).parse(body);
    return transaction(this.db, async (client) => {
      const { rows: [found] } = await client.query<Conversation>("SELECT id,agent_id,preview FROM conversations WHERE id=$1 AND owner_id=$2 FOR UPDATE", [id.parse(conversation), user.id]);
      if (!found) throw missing("Conversation not found.");
      if (!await this.catalog.canContinue(found.id, client)) throw new HttpError(403, "agent_unavailable", "Your access to this agent has changed.");
      const duplicate = await client.query<{ id: string }>("SELECT id FROM runs WHERE conversation_id=$1 AND request_id=$2", [conversation, requestId]);
      if (duplicate.rowCount) return { runId: duplicate.rows[0].id };
      const busy = await client.query("SELECT 1 FROM runs WHERE conversation_id=$1 AND status=ANY($2::text[])", [conversation, live]);
      if (busy.rowCount) throw new HttpError(409, "run_in_progress", "Wait for the current run or stop it first.");
      const agent = await this.catalog.agent(found.agent_id, client);
      const version = found.preview ? null : agent.published_id;
      let snapshot: Snapshot;
      if (found.preview) {
        if (user.role === "teacher" && !teachingConfigAllowed(agent.draft)) {
          throw invalid("Choose tools available in the teaching workspace.");
        }
        snapshot = await this.catalog.snapshot(agent.draft, client, user.role === "teacher" ? user.id : undefined);
      }
      else {
        const { rows: [published] } = await client.query<{ snapshot: Snapshot }>("SELECT snapshot FROM agent_versions WHERE id=$1", [version]);
        snapshot = published.snapshot;
      }
      const prior = await client.query<{ role: "user" | "assistant"; content: string }>(
        "SELECT role,content FROM (SELECT id,role,content FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 60) tail ORDER BY id",
        [conversation],
      );
      const pairs: ModelMessage[] = [];
      let question: string | undefined;
      for (const message of prior.rows) {
        if (message.role === "user") question = message.content;
        else if (question) {
          pairs.push({ role: "user", content: question }, { role: "assistant", content: message.content });
          question = undefined;
        }
      }
      const state: RunState = {
        messages: [...pairs, { role: "user", content: text }], calls: [], routeIndex: 0,
        used: { tokens: 0, promptTokens: 0, modelCalls: 0, toolCalls: 0, activeMs: 0 },
      };
      await client.query("INSERT INTO messages(conversation_id,role,content) VALUES($1,'user',$2)", [conversation, text]);
      await client.query("UPDATE conversations SET updated_at=now() WHERE id=$1", [conversation]);
      const { rows: [run] } = await client.query<{ id: string }>(
        "INSERT INTO runs(conversation_id,owner_id,agent_id,version_id,preview,request_id,status,snapshot,state) VALUES($1,$2,$3,$4,$5,$6,'queued',$7,$8) RETURNING id",
        [conversation, user.id, agent.id, version, found.preview, requestId, json(snapshot), json(state)],
      );
      await event(client, run.id, "queued");
      return { runId: run.id };
    });
  }

  async get(user: Account, run: string) {
    const { rows: [found] } = await this.db.query("SELECT " + publicRun + " FROM runs WHERE id=$1 AND owner_id=$2", [id.parse(run), user.id]);
    if (!found) throw missing("Run not found.");
    return found as Pick<Run, "id" | "status" | "pending" | "reason">;
  }

  async events(run: string, cursor: string) {
    return (await this.db.query<RunEvent>("SELECT seq,type,data FROM run_events WHERE run_id=$1 AND seq>$2 ORDER BY seq LIMIT 200", [run, cursor])).rows;
  }

  async claim() {
    return transaction(this.db, async (client) => {
      const { rows: [run] } = await client.query<Run>(
        "UPDATE runs SET status='running',updated_at=now() WHERE id=(SELECT id FROM runs WHERE status='queued' ORDER BY updated_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",
      );
      if (run) await event(client, run.id, "running");
      return run;
    });
  }

  async checkpoint(run: Run, type?: string, data?: unknown) {
    return transaction(this.db, async (client) => {
      const result = await client.query("UPDATE runs SET state=$2,updated_at=now() WHERE id=$1 AND status='running'", [run.id, json(run.state)]);
      if (result.rowCount && type) await event(client, run.id, type, data);
      return result.rowCount === 1;
    });
  }

  async delta(run: Run, text: string) {
    return transaction(this.db, async (client) => {
      const found = await client.query("SELECT 1 FROM runs WHERE id=$1 AND status='running' FOR UPDATE", [run.id]);
      if (found.rowCount) await event(client, run.id, "delta", { text });
      return found.rowCount === 1;
    });
  }

  async wait(run: Run, pending: PendingApproval, signature: string) {
    return transaction(this.db, async (client) => {
      const result = await client.query(
        "UPDATE runs SET state=$2,status='waiting',pending=$3,approval_expires_at=$4,updated_at=now() WHERE id=$1 AND status='running'",
        [run.id, json(run.state), json({ ...pending, signature }), pending.expiresAt],
      );
      if (result.rowCount) {
        await event(client, run.id, "approval", pending);
        await audit(client, run.owner_id, run.id, "run.approval_requested", { tool: pending.key });
      }
      return result.rowCount === 1;
    });
  }

  async decide(user: Account, run: string, body: unknown) {
    const input = z.object({ approvalId: id, accept: z.boolean() }).parse(body);
    return transaction(this.db, async (client) => {
      const { rows: [found] } = await client.query<Run & { pending: (PendingApproval & { signature: string }) | null }>(
        "SELECT * FROM runs WHERE id=$1 AND owner_id=$2 FOR UPDATE", [id.parse(run), user.id],
      );
      if (!found) throw missing("Run not found.");
      if (found.status !== "waiting" || found.pending?.id !== input.approvalId) throw new HttpError(409, "approval_closed", "This action is no longer waiting for your decision.");
      if (!await this.catalog.canContinue(found.conversation_id, client)) throw new HttpError(403, "agent_unavailable", "Your access to this agent has changed.");
      const outcome = Date.parse(found.pending.expiresAt) <= Date.now() ? "expired" : input.accept ? "approved" : "denied";
      await this.resolveWaiting(client, found, found.pending, outcome);
      return { outcome };
    });
  }

  private async resolveWaiting(client: Tx, run: Run, pending: PendingApproval & { signature: string }, outcome: NonNullable<RunState["decision"]>["outcome"]) {
    run.state.decision = { id: pending.id, fingerprint: pending.signature, outcome };
    await client.query("UPDATE runs SET status='queued',state=$2,pending=NULL,approval_expires_at=NULL,updated_at=now() WHERE id=$1", [run.id, json(run.state)]);
    await client.query("DELETE FROM run_events WHERE run_id=$1 AND type='approval'", [run.id]);
    await event(client, run.id, "approval_resolved", { outcome });
    await audit(client, run.owner_id, run.id, "run.approval_" + outcome, { tool: pending.key });
  }

  async expireApprovals() {
    await transaction(this.db, async (client) => {
      const { rows } = await client.query<Run & { pending: PendingApproval & { signature: string } }>(
        "SELECT * FROM runs WHERE status='waiting' AND approval_expires_at<=now() LIMIT 20 FOR UPDATE SKIP LOCKED",
      );
      for (const run of rows) await this.resolveWaiting(client, run, run.pending, "expired");
    });
  }

  async finish(runId: string, status: "completed" | "failed" | "cancelled" | "interrupted", reason?: string, answer?: string, usage?: RunState["used"]) {
    return transaction(this.db, async (client) => {
      if (answer) await client.query("SELECT c.id FROM conversations c JOIN runs r ON r.conversation_id=c.id WHERE r.id=$1 FOR KEY SHARE OF c", [runId]);
      const { rows: [run] } = await client.query<Run>("SELECT * FROM runs WHERE id=$1 AND status=ANY($2::text[]) FOR UPDATE", [runId, live]);
      if (!run) return false;
      if (status === "completed" && run.status !== "running") return false;
      const finalReason = run.state.inFlight && status !== "completed" ? "action_outcome_unknown" : reason;
      const used = usage ?? run.state.used;
      await client.query(
        "UPDATE runs SET status=$2,reason=$3,state=$4,pending=NULL,approval_expires_at=NULL,updated_at=now() WHERE id=$1",
        [runId, status, finalReason ?? null, json({ used })],
      );
      await client.query("DELETE FROM run_events WHERE run_id=$1 AND type='approval'", [runId]);
      if (answer) await client.query("INSERT INTO messages(conversation_id,role,content) VALUES($1,'assistant',$2)", [run.conversation_id, answer]);
      await event(client, runId, status, { reason: finalReason, usage: used });
      await audit(client, run.owner_id, runId, "run." + status, {
        agentId: run.agent_id, versionId: run.version_id, preview: run.preview, reason: finalReason, usage: used,
      });
      return true;
    });
  }

  async recover() {
    const { rows } = await this.db.query<{ id: string }>("SELECT id FROM runs WHERE status='running'");
    for (const { id } of rows) await this.finish(id, "interrupted", "server_restarted");
  }

  async removeRevoked() {
    const { rows } = await this.db.query<{ id: string }>(`
      SELECT r.id FROM runs r JOIN accounts u ON u.id=r.owner_id JOIN agents a ON a.id=r.agent_id JOIN conversations c ON c.id=r.conversation_id
      WHERE r.status=ANY($1::text[]) AND NOT (${runAccess("r.preview", "c.course_id")})`, [live],
    );
    const stopped: string[] = [];
    for (const { id } of rows) if (await this.finish(id, "cancelled", "access_revoked")) stopped.push(id);
    return stopped;
  }

  async record(actor: string, run: string, action: string, data: unknown) {
    await audit(this.db, actor, run, action, data);
  }
}
