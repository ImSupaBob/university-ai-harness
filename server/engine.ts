import { randomUUID } from "node:crypto";
import { Ajv } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { PendingApproval } from "../shared/contracts.js";
import { effectivePolicy, type Catalog, type Skill, type StoredTool } from "./catalog.js";
import { callModel, fingerprint, listMcpTools, modelPayload, modelPayloadBytes, ModelError, toolFingerprint, withMcp, type ModelMessage, type ModelTool, type ToolCall } from "./providers.js";
import type { Run, Runs } from "./runs.js";
import { workspaceTool, type Workspace } from "./workspace.js";
import { HttpError } from "./http-errors.js";
import { moodleTool, readMoodle } from "./moodle.js";
import { insightsTool, type Insights } from "./insights.js";

class Halt extends Error {
  constructor(public code: string) { super(code); }
}
class ToolBlocked extends Error {
  constructor(public code: string) { super(code); }
}

const validationOptions = { strict: false, ownProperties: true, addUsedSchema: false };
const draft7 = new Ajv(validationOptions);
const draft2019 = new Ajv2019(validationOptions);
const draft2020 = new Ajv2020(validationOptions);
function validatorFor(schema: Record<string, unknown>) {
  const dialect = schema.$schema;
  if (typeof dialect === "string" && dialect.includes("/2020-12/")) return draft2020;
  if (typeof dialect === "string" && dialect.includes("/2019-09/")) return draft2019;
  return draft7;
}
const skillTool: ModelTool = {
  name: "skill_read",
  description: "Load a listed Skill's instructions. Supply a relative reference path to read a file from that Skill.",
  schema: {
    type: "object", required: ["name"], additionalProperties: false,
    properties: { name: { type: "string" }, path: { type: "string" } },
  },
};

function nameFor(tool: StoredTool) {
  if (!tool.remote_name) return tool.key.slice("builtin:".length);
  return "mcp_" + tool.remote_name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 33) + "_" + fingerprint(tool.key).slice(0, 24);
}

function toolResult(text: string) {
  return Buffer.byteLength(text) <= 24000 ? text : Buffer.from(text).subarray(0, 23950).toString("utf8") + "\n[Tool output truncated]";
}

export class Engine {
  constructor(private catalog: Catalog, private runs: Runs, private workspace: Workspace, private insights: Insights) {}

  private async guard(run: Run, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!await this.catalog.canContinue(run.conversation_id)) throw new Halt("access_revoked");
    signal.throwIfAborted();
  }

  async execute(run: Run, cancelled: AbortSignal) {
    const { state } = run;
    const { config } = run.snapshot;
    const started = performance.now();
    const previouslyActive = state.used.activeMs;
    const remaining = config.budget.activeSeconds * 1000 - previouslyActive;
    const deadline = AbortSignal.timeout(Math.max(0, remaining));
    const signal = AbortSignal.any([cancelled, deadline]);
    const updateTime = () => { state.used.activeMs = Math.min(config.budget.activeSeconds * 1000, previouslyActive + Math.ceil(performance.now() - started)); };
    async function ensureSaved(saved: Promise<boolean>) {
      if (!await saved) throw new Halt("run_closed");
    }
    try {
      if (remaining <= 0) throw new Halt("time_budget_reached");
      await this.guard(run, signal);
      const skills = await this.catalog.loadSkills(config.skills);
      const refs = new Map(run.snapshot.tools.map((tool) => [nameFor(tool), tool]));
      const system: ModelMessage = {
        role: "system",
        content: config.instructions + (skills.length
          ? "\nAvailable Skills (call skill_read to load one when relevant):\n" + JSON.stringify(skills.map(({ name, description }) => ({ name, description })))
          : ""),
      };
      while (true) {
        await this.guard(run, signal);
        while (state.calls.length) {
          const call = state.calls[0];
          const result = await this.runTool(run, call, refs.get(call.name), skills, signal, updateTime);
          if (result === null) return;
          state.calls.shift();
          state.decision = undefined;
          state.messages.push(typeof result === "string"
            ? { role: "tool", tool_call_id: call.id, content: result }
            : { role: "tool", tool_call_id: call.id, content: result.text, ...(result.image ? { image: result.image } : {}) });
          updateTime();
          await ensureSaved(this.runs.checkpoint(run));
        }

        const available: ModelTool[] = [];
        for (const [name, snapshot] of refs) {
          const tool = await this.catalog.liveTool(snapshot.key);
          const override = config.tools.find(({ key }) => key === snapshot.key)?.policy;
          if (tool?.fingerprint === snapshot.fingerprint && effectivePolicy(tool, override) !== "deny") {
            available.push({ name, description: snapshot.description, schema: snapshot.schema });
          }
        }
        if (skills.length) available.push(skillTool);
        const usesTools = available.length > 0 || state.messages.some((message) => message.role === "tool");
        let result;
        let failure: string | undefined;
        for (let index = state.routeIndex; index < run.snapshot.models.length; index++) {
          const model = run.snapshot.models[index];
          if ((usesTools && !model.supportsTools) || !await this.catalog.modelEnabled(model.id)) continue;
          await this.guard(run, signal);
          if (state.used.modelCalls >= config.budget.modelCalls) throw new Halt("model_call_budget_reached");
          const reserve = Math.min(config.budget.tokens - state.used.tokens, model.maxOutput);
          if (reserve <= 0) throw new Halt("token_budget_reached");
          let payload = modelPayload(model, [system, ...state.messages], available, reserve);
          while (modelPayloadBytes(payload) > config.budget.contextBytes) {
            if (state.messages[0]?.role !== "user" || state.messages[1]?.role !== "assistant" || state.messages[1].tool_calls?.length) {
              throw new Halt("context_budget_reached");
            }
            // Only remove pairs before the user message that started this run.
            if (state.messages.findLastIndex((message) => message.role === "user") <= 1) throw new Halt("context_budget_reached");
            state.messages.splice(0, 2);
            payload = modelPayload(model, [system, ...state.messages], available, reserve);
          }
          state.used.modelCalls++;
          state.used.tokens += reserve;
          updateTime();
          await ensureSaved(this.runs.checkpoint(run, "model", { label: model.label }));
          await this.guard(run, signal);
          if (!await this.catalog.modelEnabled(model.id)) continue;
          try {
            result = await callModel(this.catalog.connections, model, payload, signal, async (text) => {
              signal.throwIfAborted();
              await ensureSaved(this.runs.delta(run, text));
            });
          } catch (error) {
            if (signal.aborted || !(error instanceof ModelError) || !error.retryable) throw error;
            failure = error.code;
            continue;
          }
          if (result.completion !== undefined) state.used.tokens += result.completion - reserve;
          if (result.prompt !== undefined) state.used.promptTokens += result.prompt;
          if (result.completion !== undefined && result.completion > reserve) throw new Halt("provider_token_limit_exceeded");
          state.routeIndex = index;
          break;
        }
        if (!result) throw new Halt(failure ?? "no_compatible_model");
        updateTime();
        if (!result.calls.length) {
          if (!result.content.trim()) throw new Halt("empty_model_answer");
          await this.runs.finish(run.id, "completed", result.truncated ? "answer_truncated" : undefined, result.content, state.used);
          return;
        }
        state.messages.push({
          role: "assistant", content: result.content || null,
          ...(result.reasoning ? { reasoning: { modelId: run.snapshot.models[state.routeIndex].id, text: result.reasoning } } : {}),
          tool_calls: result.calls.map(({ id, name, arguments: args }) => ({ id, type: "function", function: { name, arguments: args || "{}" } })),
        });
        state.calls = result.calls;
        await ensureSaved(this.runs.checkpoint(run, "clear"));
      }
    } catch (error) {
      updateTime();
      if (cancelled.aborted) return;
      const reason = deadline.aborted ? "time_budget_reached" : error instanceof Halt || error instanceof ModelError ? error.code : "execution_error";
      if (reason === "run_closed") return;
      const status = state.inFlight ? "interrupted" : reason === "access_revoked" ? "cancelled" : "failed";
      await this.runs.finish(run.id, status, reason, undefined, state.used);
    }
  }

  private async runTool(run: Run, call: ToolCall, pinned: StoredTool | undefined, skills: Skill[], signal: AbortSignal, updateTime: () => void) {
    const { state } = run;
    const agentPolicy = run.snapshot.config.tools.find(({ key }) => key === pinned?.key)?.policy;
    let tool = pinned ? await this.catalog.liveTool(pinned.key) : undefined;
    const isSkill = call.name === skillTool.name && skills.length > 0;
    const policy = tool ? effectivePolicy(tool, agentPolicy) : isSkill ? "allow" : "deny";
    if (state.used.toolCalls >= run.snapshot.config.budget.toolCalls && (tool || isSkill)) throw new Halt("tool_call_budget_reached");
    const record = async (outcome: string) => {
      await this.runs.record(run.owner_id, run.id, "run.tool_" + outcome, { tool: tool?.key ?? (isSkill ? skillTool.name : "unavailable") });
    };
    await this.guard(run, signal);
    if (policy === "deny" || (tool && tool.fingerprint !== pinned?.fingerprint)) {
      await record("denied");
      return "Tool unavailable or denied by policy.";
    }
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.arguments || "{}");
      const schema = tool?.schema ?? skillTool.schema;
      if (!args || typeof args !== "object" || Array.isArray(args) || !validatorFor(schema).validate(schema, args)) {
        throw new Error("invalid_args");
      }
    } catch {
      await record("invalid_arguments");
      return "Tool arguments do not match the approved schema.";
    }

    const signature = fingerprint({ tool: tool?.key, toolFingerprint: tool?.fingerprint, modelCall: call.id, args });
    const approved = state.decision?.fingerprint === signature && state.decision.outcome === "approved";
    if (state.decision?.fingerprint === signature && !approved) return "The user did not authorize this action.";
    if (policy === "approval" && !approved) {
      const pending: PendingApproval = {
        id: randomUUID(), tool: tool!.label, key: tool!.key, args, expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      updateTime();
      if (!await this.runs.wait(run, pending, signature)) throw new Halt("run_closed");
      return null;
    }
    if (state.decision && !approved) return "The approval is no longer valid for this action.";

    state.used.toolCalls++;
    updateTime();
    if (!await this.runs.checkpoint(run, "tool", { label: tool?.label ?? "Read Skill" })) throw new Halt("run_closed");
    if (isSkill) {
      const skill = skills.find(({ name }) => name === args.name);
      const result = !skill ? "Skill unavailable." : typeof args.path !== "string" ? skill.instructions
        : Object.hasOwn(skill.files, args.path) ? skill.files[args.path] : "Reference unavailable.";
      await record("completed");
      return toolResult(result);
    }
    if (!tool?.connection || !tool.remote_name) {
      await this.guard(run, signal);
      const latest = await this.catalog.liveTool(pinned!.key);
      if (latest?.fingerprint !== pinned?.fingerprint || !latest || effectivePolicy(latest, agentPolicy) === "deny" || (effectivePolicy(latest, agentPolicy) === "approval" && !approved)) {
        await record("denied");
        return "Tool unavailable or denied by policy.";
      }
      const name = workspaceTool(pinned!.key);
      if (!name) {
        if (pinned!.key === insightsTool.key) {
          try {
            const data = typeof args.courseId === "string"
              ? await this.insights.report(run.owner_id, args.courseId)
              : await this.insights.subjects(run.owner_id);
            await record("completed");
            return toolResult(JSON.stringify(data));
          } catch (error) {
            await record("failed");
            if (signal.aborted) throw signal.reason;
            return error instanceof HttpError ? error.message : "Course insights are unavailable.";
          }
        }
        await record("completed");
        return pinned!.key === moodleTool.key ? toolResult(JSON.stringify(readMoodle(args.courseId))) : new Date().toISOString();
      }
      try {
        const result = await this.workspace.run(name, run.id, run.conversation_id, args, signal);
        await record("completed");
        return { ...result, text: toolResult(result.text) };
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        await record("failed");
        return error instanceof HttpError ? error.message : "The project tool could not complete.";
      }
    }
    const { connection, remote_name: remoteName, key } = tool;
    try {
      const toolSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      const result = await withMcp(this.catalog.connections, connection, toolSignal, async (client) => {
        const catalog = await listMcpTools(client, toolSignal);
        const remote = catalog.find(({ name }) => name === remoteName);
        if (!remote || toolFingerprint(remote) !== pinned!.fingerprint) throw new ToolBlocked("Tool schema changed. Synchronize the MCP server and publish a new agent version.");
        await this.guard(run, toolSignal);
        tool = await this.catalog.liveTool(key);
        if (tool?.fingerprint !== pinned!.fingerprint) throw new ToolBlocked("Tool configuration changed.");
        const latest = effectivePolicy(tool, agentPolicy);
        if (latest === "deny" || (latest === "approval" && !approved)) throw new ToolBlocked("Tool action denied by the current policy.");
        if (!tool.read_only) state.inFlight = key;
        if (!await this.runs.checkpoint(run)) throw new Halt("run_closed");
        await this.guard(run, toolSignal);
        const reply = await client.callTool({ name: remoteName, arguments: args }, { signal: toolSignal, timeout: 20_000 });
        if (!("content" in reply)) throw new Error("Unexpected MCP tool reply.");
        state.inFlight = undefined;
        if (!await this.runs.checkpoint(run)) throw new Halt("run_closed");
        return reply;
      });
      await record(result.isError ? "failed" : "completed");
      return toolResult(JSON.stringify({
        ...(result.structuredContent ? { data: result.structuredContent } : {}),
        content: result.content.filter((item) => item.type === "text").map((item) => item.text),
        error: result.isError === true,
      }));
    } catch (error) {
      if (signal.aborted || error instanceof Halt) throw error;
      if (state.inFlight) throw new Halt("action_outcome_unknown");
      await record("failed");
      return error instanceof ToolBlocked ? error.code : "The MCP tool is unavailable.";
    }
  }
}

export class Worker {
  private active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private timer?: ReturnType<typeof setInterval>;
  private ticking?: Promise<void>;

  constructor(private runs: Runs, private engine: Engine, private onError: () => void) {}

  start() {
    this.timer = setInterval(() => this.wake(), 350);
    this.wake();
  }

  wake() {
    if (!this.timer || this.ticking) return;
    this.ticking = this.tick().catch(this.onError).finally(() => { this.ticking = undefined; });
  }

  private async tick() {
    await this.runs.expireApprovals();
    while (this.timer && this.active.size < 6) {
      const run = await this.runs.claim();
      if (!run) return;
      const controller = new AbortController();
      const done = this.engine.execute(run, controller.signal).catch(this.onError).finally(() => {
        this.active.delete(run.id);
        this.wake();
      });
      this.active.set(run.id, { controller, done });
    }
  }

  abort(id: string) { this.active.get(id)?.controller.abort(); }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.ticking;
    const active = [...this.active.values()];
    for (const { controller } of active) controller.abort();
    await Promise.all(active.map(({ done }) => done));
  }
}
