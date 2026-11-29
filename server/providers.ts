import { Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { createHash } from "node:crypto";
import type { ModelProfile } from "../shared/contracts.js";
import type { WorkspaceImage } from "../shared/workspace.js";
import type { Connections } from "./connections.js";

export type ModelTool = { name: string; description: string; schema: Record<string, unknown> };
export type ToolCall = { id: string; name: string; arguments: string };
export type ModelMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; reasoning?: { modelId: string; text: string }; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string; image?: WorkspaceImage };

export class ModelError extends Error {
  constructor(public code: string, public retryable = false) {
    super(code);
  }
}

export function modelPayload(model: ModelProfile, messages: ModelMessage[], tools: ModelTool[], cap: number) {
  const wire: unknown[] = [];
  const images: { type: "image_url"; image_url: { url: string } }[] = [];
  const flushImages = () => {
    if (!images.length) return;
    wire.push({ role: "user", content: [{ type: "text", text: "Images returned by the preceding project read calls, in order." }, ...images] });
    images.length = 0;
  };
  for (const message of messages) {
    if (message.role === "tool") {
      const { image, ...toolResult } = message;
      wire.push(toolResult);
      if (model.supportsImages && image) images.push({ type: "image_url", image_url: { url: "data:" + image.mime + ";base64," + image.data } });
    } else {
      flushImages();
      if (message.role === "assistant" && message.reasoning) {
        const { reasoning, ...assistant } = message;
        wire.push(reasoning.modelId === model.id ? { ...assistant, reasoning_content: reasoning.text } : assistant);
      } else wire.push(message);
    }
  }
  flushImages();
  return {
    model: model.name,
    messages: wire,
    stream: true, [model.tokenField]: cap,
    ...(model.includeUsage ? { stream_options: { include_usage: true } } : {}),
    ...(tools.length ? { tools: tools.map(({ name, description, schema }) => ({ type: "function", function: { name, description, parameters: schema } })) } : {}),
  };
}

export function modelPayloadBytes(payload: ReturnType<typeof modelPayload>) {
  return Buffer.byteLength(JSON.stringify(payload, (key, value: unknown) =>
    key === "url" && typeof value === "string" && value.startsWith("data:image/") ? "[image]" : value));
}

async function* streamData(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let data: string[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new ModelError("model_response_too_large");
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (!line && data.length) {
          yield data.join("\n");
          data = [];
        }
        newline = buffer.indexOf("\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

type ProviderChunk = {
  error?: unknown;
  usage?: { completion_tokens?: number; prompt_tokens?: number } | null;
  choices?: { finish_reason?: string | null; delta?: { content?: string | null; reasoning_content?: string | null; tool_calls?: {
    index: number; id?: string; function?: { name?: string; arguments?: string };
  }[] } }[];
};

export async function callModel(
  connections: Connections,
  model: ModelProfile,
  payload: ReturnType<typeof modelPayload>,
  signal: AbortSignal,
  onDelta: (text: string) => Promise<void>,
) {
  const { url, token } = connections.get(model.connection, "model");
  let observed = false;
  try {
    const response = await fetch(url.replace(/\/$/, "") + "/chat/completions", {
      method: "POST", redirect: "error", body: JSON.stringify(payload), signal,
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelError("model_http_" + response.status, response.status === 429 || response.status >= 500);
    }
    if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
      await response.body?.cancel();
      throw new ModelError("invalid_model_response");
    }
    let content = "";
    let reasoning = "";
    let reason: string | undefined;
    let completion: number | undefined;
    let prompt: number | undefined;
    const assembled = new Map<number, ToolCall>();
    let done = false;
    for await (const data of streamData(response.body)) {
      if (data === "[DONE]") {
        done = true;
        break;
      }
      const chunk = JSON.parse(data) as ProviderChunk;
      if (chunk.error) throw new ModelError("model_stream_error");
      if (Number.isSafeInteger(chunk.usage?.completion_tokens) && chunk.usage!.completion_tokens! >= 0) completion = chunk.usage!.completion_tokens;
      if (Number.isSafeInteger(chunk.usage?.prompt_tokens) && chunk.usage!.prompt_tokens! >= 0) prompt = chunk.usage!.prompt_tokens;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) reason = choice.finish_reason;
      if (typeof choice.delta?.reasoning_content === "string" && choice.delta.reasoning_content) {
        observed = true;
        reasoning += choice.delta.reasoning_content;
        if (Buffer.byteLength(reasoning) > 65536) throw new ModelError("model_response_too_large");
      }
      if (typeof choice.delta?.content === "string" && choice.delta.content) {
        observed = true;
        content += choice.delta.content;
        if (Buffer.byteLength(content) > 65536) throw new ModelError("model_response_too_large");
        await onDelta(choice.delta.content);
      }
      for (const part of choice.delta?.tool_calls ?? []) {
        observed = true;
        if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 24) throw new ModelError("invalid_tool_response");
        const call = assembled.get(part.index) ?? { id: "", name: "", arguments: "" };
        call.id += part.id ?? "";
        call.name += part.function?.name ?? "";
        call.arguments += part.function?.arguments ?? "";
        if (call.id.length > 160 || call.name.length > 128 || Buffer.byteLength(call.arguments) > 16384) throw new ModelError("invalid_tool_response");
        assembled.set(part.index, call);
      }
    }
    if (!done || !reason) throw new ModelError("model_stream_interrupted", !observed);
    if (reason === "content_filter") throw new ModelError("model_content_filtered");
    const calls = [...assembled.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    if (calls.length && (reason !== "tool_calls" || calls.some((call) => !call.id || !call.name) || new Set(calls.map((call) => call.id)).size !== calls.length)) {
      throw new ModelError("invalid_tool_response");
    }
    if (reason === "tool_calls" && !calls.length) throw new ModelError("invalid_tool_response");
    return { content, reasoning, calls, completion, prompt, truncated: reason === "length" };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ModelError) throw error;
    const disconnect = error instanceof TypeError;
    throw new ModelError(disconnect ? "model_connection_failed" : "invalid_model_response", disconnect && !observed);
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)]));
  }
  return value;
}

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export function toolFingerprint(tool: Tool) {
  return fingerprint({ name: tool.name, input: tool.inputSchema, output: tool.outputSchema, annotations: tool.annotations, description: tool.description });
}

export async function withMcp<T>(connections: Connections, id: string, signal: AbortSignal, work: (client: Client) => Promise<T>) {
  const { url, token } = connections.get(id, "mcp");
  const endpoint = new URL(url);
  const client = new Client({ name: "university-agent-platform", version: "0.1.0" }, { versionNegotiation: { mode: "auto" } });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { redirect: "error", headers: token ? { authorization: "Bearer " + token } : {} },
    fetch: (input, init) => {
      const requested = new URL(input instanceof Request ? input.url : String(input));
      if (requested.href !== endpoint.href) throw new Error("MCP endpoint changed.");
      return fetch(input, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
    },
  });
  try {
    await client.connect(transport);
    return await work(client);
  } finally {
    void client.close().catch(() => {});
  }
}

export async function listMcpTools(client: Client, signal: AbortSignal) {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15_000 });
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (tools.length > 250 || (cursor && !page.tools.length)) throw new Error("MCP catalog exceeds the supported size.");
  } while (cursor);
  return tools;
}
