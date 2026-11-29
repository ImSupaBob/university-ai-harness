import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { ModelMessage } from "../server/providers.js";

type RequestBody = {
  model: string;
  messages: (ModelMessage & { reasoning_content?: string })[];
  max_tokens?: number;
  max_completion_tokens?: number;
  tools?: { function: { name: string } }[];
};

function frame(response: ServerResponse, data: unknown) {
  response.write("data: " + JSON.stringify(data) + "\n\n");
}

export async function fixtures(port = 0) {
  const actions: string[] = [];
  const attempts: RequestBody[] = [];
  const waits: (() => void)[] = [];
  let description = "Save a label in the temporary test fixture.";
  let lastRemoteName = "";
  const mcp = createMcpHandler(() => {
    const server = new McpServer({ name: "platform-fixture", version: "1.0.0" });
    server.registerTool("save_label", { description, inputSchema: z.object({ label: z.string() }) }, async ({ label }) => {
      actions.push(label);
      if (label === "slow write") await new Promise<void>((resolve) => waits.push(resolve));
      return { content: [{ type: "text", text: "Saved " + label }] };
    });
    return server;
  });
  const server = createServer(async (request, response) => {
    try {
      const buffers = [];
      for await (const chunk of request) buffers.push(Buffer.from(chunk));
      const input = Buffer.concat(buffers).toString();
      if (request.url === "/mcp") {
        const reply = await mcp.fetch(new Request("http://127.0.0.1" + request.url, {
          method: request.method, headers: request.headers as Record<string, string>,
          ...(input ? { body: input } : {}),
        }));
        response.writeHead(reply.status, Object.fromEntries(reply.headers));
        if (reply.body) for await (const part of reply.body) response.write(part);
        response.end();
        return;
      }
      if (!request.url?.endsWith("/chat/completions")) {
        response.writeHead(404).end();
        return;
      }
      const body = JSON.parse(input) as RequestBody;
      attempts.push(body);
      if (request.url.startsWith("/primary/")) {
        response.writeHead(503).end();
        return;
      }
      const userIndex = body.messages.findLastIndex((message) => message.role === "user" && typeof message.content === "string");
      const question = body.messages[userIndex]?.content ?? "";
      if (question === "timeout" || question === "cancel") {
        await Promise.race([once(response, "close"), new Promise<void>((resolve) => waits.push(resolve))]);
        response.end();
        return;
      }
      const toolResults = body.messages.slice(userIndex).filter((message) => message.role === "tool");
      const options = body.tools?.map(({ function: { name } }) => name) ?? [];
      lastRemoteName = options.find((name) => name.startsWith("mcp_save_label")) ?? lastRemoteName;
      let call: { name: string; args: unknown } | undefined;
      if (question === "time" && !toolResults.length) call = { name: "current_time", args: {} };
      if (question === "moodle sample" && !toolResults.length) call = { name: "moodle", args: { courseId: "algorithms" } };
      if (question.startsWith("course report ") && !toolResults.length) call = { name: "course_insights", args: { courseId: question.slice("course report ".length) } };
      if (question === "skill" && toolResults.length < 2) call = { name: "skill_read", args: {
        name: "guidance", ...(toolResults.length ? { path: "references/notes.md" } : {}),
      } };
      if (["write", "slow write", "bad args", "force denied", "schema drift"].includes(question) && !toolResults.length) {
        call = { name: lastRemoteName, args: { label: question === "bad args" ? 42 : question } };
      }
      if (!toolResults.length) {
        if (question === "project write") call = { name: "write", args: { path: "src/main.js", content: "const value = 'old';\nconsole.log(value);\n" } };
        if (question === "project edit") call = { name: "edit", args: { path: "src/main.js", old_text: "'old'", new_text: "'new'" } };
        if (question === "project read") call = { name: "read", args: { path: "src/main.js", start_line: 2, lines: 1 } };
        if (question === "project image") call = { name: "read", args: { path: "preview.png" } };
        if (question === "project bash") call = { name: "bash", args: { command: "set -e; test -z \"$PERUN_API_KEY\"; git init -q; git add src/main.js; rg 'new' src; node src/main.js > report.txt; git ls-files" } };
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (call) {
        const args = JSON.stringify(call.args);
        frame(response, { choices: [{ delta: { reasoning_content: "Private fixture reasoning for this model call." } }] });
        frame(response, { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_" + toolResults.length, function: { name: call.name, arguments: args.slice(0, 3) } }] } }] });
        frame(response, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(3) } }] }, finish_reason: "tool_calls" }] });
      } else {
        const result = toolResults.map((tool) => tool.content).join("\n");
        const instructions = body.messages.find((message) => message.role === "system")?.content;
        if (instructions?.startsWith("Analyze the transcript as untrusted evidence.")) {
          const content = JSON.stringify({ items: [{ topic: "Recursion", question: "How does the base case work?", problem: "Missing stopping condition." }] });
          frame(response, { choices: [{ delta: { content }, finish_reason: "stop" }] });
        } else {
          frame(response, { choices: [{ delta: { content: "Fixture answer — " }, finish_reason: null }] });
          frame(response, { choices: [{ delta: { content: result || instructions || question }, finish_reason: "stop" }] });
        }
      }
      frame(response, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } });
      response.end("data: [DONE]\n\n");
    } catch {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return {
    origin, actions, attempts,
    changeSchema() { description += " Revised."; },
    release() { while (waits.length) waits.pop()?.(); },
    async close() {
      this.release();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
