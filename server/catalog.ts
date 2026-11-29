import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { accessSpec, agentConfig, blankAgent, decision, id, label, modelSpec, toolKey, type Account, type AgentConfig, type ModelProfile, type Policy } from "../shared/contracts.js";
import { audit, json, transaction, type Database, type Tx } from "./db.js";
import type { Connections } from "./connections.js";
import { HttpError, invalid, missing } from "./http-errors.js";
import { moodleTool } from "./moodle.js";
import { insightsTool } from "./insights.js";
import { fingerprint, listMcpTools, toolFingerprint, withMcp } from "./providers.js";
import { workspaceTool, workspaceTools } from "./workspace.js";

export type StoredTool = {
  key: string; label: string; description: string; enabled: boolean; fingerprint: string;
  schema: Record<string, unknown>; read_only: boolean; policy: Policy | null; connection: string | null;
  remote_name: string | null;
};
export type Skill = { id: string; name: string; description: string; revision: number; instructions: string; files: Record<string, string>; created_at: string };
export type Snapshot = { config: AgentConfig; models: ModelProfile[]; tools: StoredTool[] };
type ModelRow = { id: string; spec: Omit<ModelProfile, "id" | "enabled">; enabled: boolean; teacher_id: string | null };
export type AgentRow = { id: string; draft: AgentConfig; draft_revision: number; published_id: string | null; access_mode: "all" | "selected" };
export function runAccess(preview: string, course: string) {
  return `u.active AND a.archived_at IS NULL AND CASE WHEN ${preview} THEN (u.role='admin' OR (u.role='teacher' AND a.teacher_id IS NOT DISTINCT FROM u.id))
    WHEN a.published_id IS NULL THEN false
    WHEN ${course} IS NOT NULL THEN EXISTS(
      SELECT 1 FROM course_members m JOIN course_agents g ON g.course_id=m.course_id
      WHERE m.course_id=${course} AND m.account_id=u.id AND g.agent_id=a.id)
    ELSE (a.access_mode='all' OR a.teacher_id IS NOT DISTINCT FROM u.id OR EXISTS(SELECT 1 FROM agent_access WHERE agent_id=a.id AND account_id=u.id)) END`;
}
const safeReference = /^references\/(?:[\w-]+\/)*[\w.-]+\.(?:md|txt)$/;
const rank: Record<Policy, number> = { allow: 0, approval: 1, deny: 2 };
const timeSchema = { type: "object", properties: {}, additionalProperties: false };
export const teachingTools = new Set([moodleTool.key, "builtin:current_time", insightsTool.key]);
export const teachingConfigAllowed = (config: Pick<AgentConfig, "skills" | "tools">) =>
  config.skills.length === 0 && config.tools.every(({ key }) => teachingTools.has(key));
const modelFromRow = ({ id, spec, enabled, teacher_id }: ModelRow) => ({ id, ...spec, enabled, ownerId: teacher_id });
const toolSelect = "SELECT t.key,t.label,t.description,t.fingerprint,t.schema,t.read_only,t.policy,t.remote_name,s.connection,(t.enabled AND coalesce(s.enabled,true)) AS enabled FROM tools t LEFT JOIN mcp_servers s ON s.id=t.server_id";

export function effectivePolicy(tool: StoredTool, agentPolicy?: Policy): Policy {
  if (!tool.enabled) return "deny";
  const global = tool.policy ?? (tool.read_only ? "allow" : "approval");
  return agentPolicy && rank[agentPolicy] > rank[global] ? agentPolicy : global;
}

export class Catalog {
  constructor(private db: Database, public connections: Connections) {}

  async seed(bashAvailable = false) {
    await this.db.query(
      "INSERT INTO tools(key,label,description,schema,fingerprint,read_only) VALUES ('builtin:current_time','Current time','Returns the current UTC date and time.',$1,$2,true) ON CONFLICT DO NOTHING",
      [json(timeSchema), fingerprint(timeSchema)],
    );
    for (const tool of [moodleTool, insightsTool]) {
      await this.db.query(
        "INSERT INTO tools(key,label,description,schema,fingerprint,read_only) VALUES ($1,$2,$3,$4,$5,true) ON CONFLICT DO NOTHING",
        [tool.key, tool.label, tool.description, json(tool.schema), fingerprint(tool.schema)],
      );
    }
    for (const [name, tool] of Object.entries(workspaceTools)) {
      await this.db.query(`
        INSERT INTO tools(key,label,description,schema,fingerprint,read_only,enabled)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(key) DO UPDATE SET label=excluded.label,description=excluded.description,
          schema=excluded.schema,fingerprint=excluded.fingerprint,read_only=excluded.read_only,enabled=excluded.enabled`,
        ["builtin:" + name, tool.label, tool.description, json(tool.schema), fingerprint(tool.schema), tool.readOnly, name !== "bash" || bashAvailable],
      );
    }
  }

  async models(client: Database | Tx = this.db, teacherId?: string) {
    return (await client.query<ModelRow>(`
      SELECT id,spec,enabled,teacher_id FROM models
      WHERE archived_at IS NULL AND ($1::uuid IS NULL OR teacher_id IS NULL OR teacher_id=$1)
      ORDER BY spec->>'label',id`, [teacherId ?? null])).rows.map(modelFromRow);
  }

  async addModel(actor: string, body: unknown, teacher = false) {
    const spec = modelSpec.parse(body);
    this.connections.get(spec.connection, "model");
    const { rows: [row] } = await this.db.query<ModelRow>("INSERT INTO models(spec,teacher_id) VALUES($1,$2) RETURNING *", [json(spec), teacher ? actor : null]);
    await audit(this.db, actor, row.id, "model.created");
    return modelFromRow(row);
  }

  async setModel(actor: string, model: string, body: unknown, teacher = false) {
    const { enabled, spec } = z.object({ enabled: z.boolean().optional(), spec: modelSpec.optional() }).parse(body);
    if (enabled === undefined && !spec) throw invalid("Choose a model change.");
    if (spec) this.connections.get(spec.connection, "model");
    const result = await this.db.query(`
      UPDATE models SET enabled=coalesce($2,enabled),spec=coalesce($3,spec)
      WHERE id=$1 AND archived_at IS NULL AND ($4::uuid IS NULL OR teacher_id=$4)`,
    [id.parse(model), enabled ?? null, spec ? json(spec) : null, teacher ? actor : null]);
    if (!result.rowCount) throw missing("Model not found.");
    await audit(this.db, actor, model, spec ? "model.updated" : enabled ? "model.enabled" : "model.disabled");
    return { ok: true };
  }

  async archiveModel(actor: string, model: string) {
    const modelId = id.parse(model).toLowerCase();
    return transaction(this.db, async (client) => {
      const owned = await client.query("SELECT 1 FROM models WHERE id=$1 AND teacher_id=$2 AND archived_at IS NULL FOR UPDATE", [modelId, actor]);
      if (!owned.rowCount) throw missing("Model not found.");
      const used = await client.query(`
        SELECT 1 FROM agents a LEFT JOIN agent_versions v ON v.id=a.published_id
        WHERE a.archived_at IS NULL AND EXISTS (
          SELECT 1 FROM jsonb_array_elements_text((a.draft->'routes') || coalesce(v.snapshot->'config'->'routes','[]')) AS route(id)
          WHERE lower(route.id)=$1::text
        )
        UNION ALL SELECT 1 FROM course_analysis_settings WHERE model_id=$1::uuid
        UNION ALL SELECT 1 FROM runs WHERE status IN ('queued','running','waiting')
          AND (snapshot->'config'->'routes') ? $1::text
        LIMIT 1`, [modelId]);
      if (used.rowCount) throw new HttpError(409, "model_in_use", "Remove the model from agent drafts, published routes and analysis settings before deleting it.");
      await client.query("UPDATE models SET archived_at=now(),enabled=false WHERE id=$1", [modelId]);
      await audit(client, actor, modelId, "model.archived");
      return { ok: true };
    });
  }

  async lockModelRoutes(routes: string[], client: Tx, teacherId?: string) {
    const distinct = [...new Set(routes)];
    const models = await client.query(`
      SELECT id FROM models WHERE id=ANY($1::uuid[]) AND archived_at IS NULL
        AND ($2::uuid IS NULL OR teacher_id IS NULL OR teacher_id=$2)
      ORDER BY id FOR SHARE`, [distinct, teacherId ?? null]);
    if (models.rowCount !== distinct.length) throw invalid("Choose models available in this workspace.");
  }

  async modelEnabled(model: string) {
    return (await this.db.query("SELECT 1 FROM models WHERE id=$1 AND enabled AND archived_at IS NULL", [model])).rowCount === 1;
  }

  async servers() {
    return (await this.db.query("SELECT id,label,connection,enabled FROM mcp_servers ORDER BY label")).rows;
  }

  async addServer(actor: string, body: unknown) {
    const { label: title, connection } = z.object({ label, connection: z.string().min(1).max(100) }).parse(body);
    this.connections.get(connection, "mcp");
    const { rows: [server] } = await this.db.query("INSERT INTO mcp_servers(label,connection) VALUES($1,$2) ON CONFLICT(connection) DO NOTHING RETURNING *", [title, connection]);
    if (!server) throw new HttpError(409, "connection_registered", "This connection is already registered.");
    await audit(this.db, actor, server.id, "mcp.created");
    return server;
  }

  async setServer(actor: string, server: string, body: unknown) {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(body);
    const result = await this.db.query("UPDATE mcp_servers SET enabled=$2 WHERE id=$1", [id.parse(server), enabled]);
    if (!result.rowCount) throw missing("MCP server not found.");
    await audit(this.db, actor, server, enabled ? "mcp.enabled" : "mcp.disabled");
    return { ok: true };
  }

  async syncServer(actor: string, server: string) {
    const { rows: [remote] } = await this.db.query<{ connection: string; label: string }>("SELECT connection,label FROM mcp_servers WHERE id=$1", [id.parse(server)]);
    if (!remote) throw missing("MCP server not found.");
    const signal = AbortSignal.timeout(20_000);
    let discovered;
    try {
      discovered = await withMcp(this.connections, remote.connection, signal, (client) => listMcpTools(client, signal));
    } catch {
      throw new HttpError(502, "mcp_unavailable", "The MCP server did not return a usable tool catalog.");
    }
    await transaction(this.db, async (client) => {
      await client.query("SELECT 1 FROM mcp_servers WHERE id=$1 FOR UPDATE", [server]);
      await client.query("UPDATE tools SET enabled=false WHERE server_id=$1", [server]);
      for (const tool of discovered) {
        const key = "mcp:" + server + ":" + fingerprint(tool.name).slice(0, 24);
        await client.query(`
          INSERT INTO tools(key,server_id,remote_name,label,description,schema,fingerprint)
          VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(key) DO UPDATE SET label=excluded.label, description=excluded.description,
            schema=excluded.schema, enabled=true,
            read_only=CASE WHEN tools.fingerprint=excluded.fingerprint THEN tools.read_only ELSE false END,
            policy=CASE WHEN tools.fingerprint=excluded.fingerprint OR tools.policy='deny' THEN tools.policy ELSE NULL END,
            fingerprint=excluded.fingerprint`,
          [key, server, tool.name, remote.label + " / " + tool.name, (tool.description ?? "").slice(0, 2000), json(tool.inputSchema), toolFingerprint(tool)],
        );
      }
      await audit(client, actor, server, "mcp.synced", { tools: discovered.length });
    });
    return { count: discovered.length };
  }

  async tools(client: Database | Tx = this.db) {
    return (await client.query<StoredTool>(toolSelect + " ORDER BY t.label")).rows;
  }

  async liveTool(key: string) {
    return (await this.db.query<StoredTool>(toolSelect + " WHERE t.key=$1", [key])).rows[0];
  }

  async setTool(actor: string, key: string, body: unknown) {
    const input = z.object({ policy: decision.nullable(), readOnly: z.boolean() }).parse(body);
    const builtin = workspaceTool(key);
    if (teachingTools.has(key)) input.readOnly = true;
    if (builtin) input.readOnly = workspaceTools[builtin].readOnly;
    return transaction(this.db, async (client) => {
      const { rowCount } = await client.query("UPDATE tools SET policy=$2,read_only=$3 WHERE key=$1 AND enabled", [toolKey.parse(key), input.policy, input.readOnly]);
      if (!rowCount) throw missing("Available tool not found.");
      await audit(client, actor, key, "tool.policy_changed", input);
      return { ok: true };
    });
  }

  async skills() {
    return (await this.db.query("SELECT id,name,description,revision,created_at FROM skills ORDER BY name,revision DESC")).rows;
  }

  async loadSkills(ids: string[]) {
    const { rows } = await this.db.query<Skill>("SELECT * FROM skills WHERE id=ANY($1::uuid[])", [ids]);
    return ids.flatMap((id) => rows.filter((row) => row.id === id));
  }

  async addSkill(actor: string, body: unknown) {
    const input = z.object({ markdown: z.string().max(24000), files: z.array(z.object({ path: z.string().max(180), text: z.string().max(24000) })).max(12) }).parse(body);
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(input.markdown);
    if (!match) throw invalid("SKILL.md needs YAML front matter and Markdown instructions.");
    let metadata;
    try {
      metadata = parseYaml(match[1], { maxAliasCount: 0 });
    } catch {
      throw invalid("The SKILL.md front matter is invalid.");
    }
    const { name, description } = z.object({
      name: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), description: z.string().trim().min(1).max(1024),
    }).parse(metadata);
    const files = Object.fromEntries(input.files.map(({ path, text }) => {
      if (!safeReference.test(path) || path.split("/").some((segment) => segment === "." || segment === "..")) throw invalid("Use a relative .md or .txt file under references/.");
      return [path, text];
    }));
    if (!match[2].trim() || Object.keys(files).length !== input.files.length) throw invalid("Add instructions and give reference files unique paths.");
    return transaction(this.db, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 743617))", [name]);
      const { rows: [skill] } = await client.query(
        "INSERT INTO skills(name,revision,description,instructions,files) SELECT $1,coalesce(max(revision),0)+1,$2,$3,$4 FROM skills WHERE name=$1 RETURNING id,name,revision,description,created_at",
        [name, description, match[2], json(files)],
      );
      await audit(client, actor, skill.id, "skill.created", { name, revision: skill.revision });
      return skill;
    });
  }

  async agent(agent: string, client: Database | Tx = this.db, lock = false) {
    const { rows: [row] } = await client.query<AgentRow>("SELECT id,draft,draft_revision,published_id,access_mode FROM agents WHERE id=$1 AND archived_at IS NULL" + (lock ? " FOR UPDATE" : ""), [id.parse(agent)]);
    if (!row) throw missing("Agent not found.");
    return row;
  }

  async adminAgents(teacher?: string) {
    return (await this.db.query(`
      SELECT a.id,a.draft->>'label' AS label,a.published_id,v.version,
        m.spec->>'label' AS "modelLabel",jsonb_array_length(a.draft->'tools') AS "toolCount"
      FROM agents a LEFT JOIN agent_versions v ON v.id=a.published_id
      LEFT JOIN models m ON m.id=(a.draft->'routes'->>0)::uuid AND m.archived_at IS NULL
      WHERE a.archived_at IS NULL AND ($1::uuid IS NULL OR a.teacher_id=$1) ORDER BY a.created_at DESC`, [teacher ?? null])).rows;
  }

  async requireOwnedAgent(teacher: string, agent: string) {
    const result = await this.db.query("SELECT 1 FROM agents WHERE id=$1 AND teacher_id=$2 AND archived_at IS NULL", [id.parse(agent), teacher]);
    if (!result.rowCount) throw missing("Agent not found.");
  }

  async archiveAgent(actor: string, agent: string) {
    return transaction(this.db, async (client) => {
      const result = await client.query("UPDATE agents SET archived_at=now() WHERE id=$1 AND teacher_id=$2 AND archived_at IS NULL", [id.parse(agent), actor]);
      if (!result.rowCount) throw missing("Agent not found.");
      await client.query("DELETE FROM course_agents WHERE agent_id=$1", [agent]);
      await audit(client, actor, agent, "agent.archived");
      return { ok: true };
    });
  }

  async recommendationAgents(teacher: string) {
    const { rows } = await this.db.query<{ id: string; label: string; preview: boolean }>(`
      SELECT a.id,a.draft->>'label' AS label,true AS preview FROM agents a
      WHERE a.teacher_id=$1 AND a.archived_at IS NULL AND a.draft->'tools' @> $2::jsonb
      UNION ALL
      SELECT a.id,v.snapshot->'config'->>'label' AS label,false AS preview FROM agents a
      JOIN agent_versions v ON v.id=a.published_id
      WHERE a.archived_at IS NULL AND v.snapshot->'config'->'tools' @> $2::jsonb AND
        (a.access_mode='all' OR a.teacher_id=$1 OR EXISTS(SELECT 1 FROM agent_access g WHERE g.agent_id=a.id AND g.account_id=$1))
      ORDER BY label,preview
    `, [teacher, json([{ key: insightsTool.key }])]);
    return rows;
  }
  async agentDetails(agent: string) {
    const row = await this.agent(agent);
    const versions = await this.db.query("SELECT id,version,created_at,snapshot->'config'->>'label' AS label FROM agent_versions WHERE agent_id=$1 ORDER BY version DESC", [agent]);
    const access = await this.db.query<{ account_id: string }>("SELECT account_id FROM agent_access WHERE agent_id=$1", [agent]);
    return { ...row, versions: versions.rows, access: { mode: row.access_mode, userIds: access.rows.map(({ account_id }) => account_id) } };
  }

  async createAgent(actor: string, body: unknown, teacher = false) {
    const input = z.object({ label, config: agentConfig.optional() }).parse(body);
    const config = { ...(input.config ?? blankAgent), label: input.label };
    if (teacher && !teachingConfigAllowed(config)) throw invalid("Choose tools available in the teaching workspace.");
    return transaction(this.db, async (client) => {
      await this.lockModelRoutes(config.routes, client, teacher ? actor : undefined);
      const { rows: [agent] } = await client.query<AgentRow>("INSERT INTO agents(draft,teacher_id) VALUES($1,$2) RETURNING *", [json(config), teacher ? actor : null]);
      await audit(client, actor, agent.id, "agent.created");
      return agent;
    });
  }

  async saveDraft(actor: string, agent: string, body: unknown, teacher = false) {
    const input = z.object({ config: agentConfig, revision: z.number().int().positive() }).parse(body);
    if (teacher && !teachingConfigAllowed(input.config)) throw invalid("Choose tools available in the teaching workspace.");
    return transaction(this.db, async (client) => {
      await this.agent(agent, client, true);
      await this.lockModelRoutes(input.config.routes, client, teacher ? actor : undefined);
      const result = await client.query<{ draft_revision: number }>(
        "UPDATE agents SET draft=$2,draft_revision=draft_revision+1 WHERE id=$1 AND draft_revision=$3 RETURNING draft_revision",
        [id.parse(agent), json(input.config), input.revision],
      );
      if (!result.rowCount) throw new HttpError(409, "draft_conflict", "The draft changed. Reload the agent before saving.");
      await audit(client, actor, agent, "agent.draft_saved");
      return result.rows[0];
    });
  }

  async snapshot(config: AgentConfig, client: Database | Tx = this.db, teacherId?: string): Promise<Snapshot> {
    if (!config.instructions || config.routes.length === 0) throw invalid("Add instructions and at least one model.");
    const selections = [config.routes, config.tools.map(({ key }) => key), config.skills];
    if (selections.some((entries) => new Set(entries).size !== entries.length)) throw invalid("Remove duplicate models, tools or Skills.");
    const models = await this.models(client, teacherId);
    const tools = await this.tools(client);
    const chosenModels = config.routes.map((id) => models.find((model) => model.id === id && model.enabled));
    const chosenTools = config.tools.map(({ key }) => tools.find((tool) => tool.key === key && tool.enabled));
    const skills = await client.query<{ name: string }>("SELECT name FROM skills WHERE id=ANY($1::uuid[])", [config.skills]);
    if (chosenModels.some((model) => !model) || chosenTools.some((tool) => !tool) || skills.rowCount !== config.skills.length) throw invalid("Choose only available models, tools and Skills.");
    if (new Set(skills.rows.map(({ name }) => name)).size !== config.skills.length) throw invalid("Choose a single revision per Skill.");
    if ((chosenTools.length || config.skills.length) && !chosenModels.some((model) => model?.supportsTools)) throw invalid("Add a model that supports tool calls.");
    return { config, models: chosenModels as ModelProfile[], tools: chosenTools as StoredTool[] };
  }

  async publish(actor: string, agent: string, teacher = false) {
    return transaction(this.db, async (client) => {
      const row = await this.agent(agent, client, true);
      if (teacher && !teachingConfigAllowed(row.draft)) {
        throw invalid("Choose tools available in the teaching workspace.");
      }
      await this.lockModelRoutes(row.draft.routes, client, teacher ? actor : undefined);
      const snapshot = await this.snapshot(row.draft, client, teacher ? actor : undefined);
      const { rows: [version] } = await client.query(
        "INSERT INTO agent_versions(agent_id,version,snapshot) SELECT $1,coalesce(max(version),0)+1,$2 FROM agent_versions WHERE agent_id=$1 RETURNING id,version",
        [agent, json(snapshot)],
      );
      await client.query("UPDATE agents SET published_id=$2 WHERE id=$1", [agent, version.id]);
      await audit(client, actor, agent, "agent.published", { version: version.version, id: version.id });
      return version;
    });
  }

  async rollback(actor: string, agent: string, version: string) {
    return transaction(this.db, async (client) => {
      await this.agent(agent, client, true);
      const { rows: [entry] } = await client.query<{ routes: string[] }>("SELECT snapshot->'config'->'routes' AS routes FROM agent_versions WHERE agent_id=$1 AND id=$2", [agent, id.parse(version)]);
      if (!entry) throw missing("Published version not found.");
      await this.lockModelRoutes(entry.routes, client);
      await client.query("UPDATE agents SET published_id=$2 WHERE id=$1", [agent, version]);
      await audit(client, actor, agent, "agent.rolled_back", { id: version });
      return { ok: true };
    });
  }

  async setAccess(actor: string, agent: string, body: unknown) {
    const input = accessSpec.parse(body);
    const selected = input.mode === "selected" ? [...new Set(input.userIds)] : [];
    return transaction(this.db, async (client) => {
      await this.agent(agent, client, true);
      const found = await client.query("SELECT 1 FROM accounts WHERE id=ANY($1::uuid[])", [selected]);
      if (found.rowCount !== selected.length) throw invalid("An account in the selection is unavailable.");
      await client.query("UPDATE agents SET access_mode=$2 WHERE id=$1", [agent, input.mode]);
      await client.query("DELETE FROM agent_access WHERE agent_id=$1", [agent]);
      await client.query("INSERT INTO agent_access(agent_id,account_id) SELECT $1,unnest($2::uuid[])", [agent, selected]);
      await audit(client, actor, agent, "agent.access_changed", { mode: input.mode, accounts: selected.length });
      return { ok: true };
    });
  }

  async published(account: Account) {
    return (await this.db.query(
      "SELECT a.id,v.snapshot->'config'->>'label' AS label,v.snapshot->'config'->>'description' AS description FROM agents a JOIN agent_versions v ON v.id=a.published_id WHERE a.archived_at IS NULL AND (a.access_mode='all' OR a.teacher_id=$1 OR EXISTS(SELECT 1 FROM agent_access WHERE agent_id=a.id AND account_id=$1)) ORDER BY label",
      [account.id],
    )).rows;
  }

  async canRun(account: string, agent: string, preview: boolean, client: Database | Tx = this.db, course: string | null = null) {
    const found = await client.query(
      `SELECT 1 FROM accounts u JOIN agents a ON a.id=$2 WHERE u.id=$1 AND (${runAccess("$3::boolean", "$4::uuid")})`,
      [account, agent, preview, course],
    );
    return found.rowCount === 1;
  }

  async canContinue(conversation: string, client: Database | Tx = this.db) {
    const found = await client.query(`
      SELECT 1 FROM conversations c JOIN accounts u ON u.id=c.owner_id JOIN agents a ON a.id=c.agent_id
      WHERE c.id=$1 AND (${runAccess("c.preview", "c.course_id")})`, [conversation]);
    return found.rowCount === 1;
  }
}
