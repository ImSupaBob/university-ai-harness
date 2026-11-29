import { createHash, timingSafeEqual } from "node:crypto";
import Fastify from "fastify";
import { bashPayloadBytes, DockerBashRunner, parseBashRequest } from "./workspace-bash.js";

const token = process.env.WORKSPACE_BASH_TOKEN;
const image = process.env.WORKSPACE_BASH_IMAGE;
if (!token || token.length < 24 || !image) throw new Error("Set WORKSPACE_BASH_TOKEN and WORKSPACE_BASH_IMAGE.");
const hash = (input: string) => createHash("sha256").update(input).digest();
const expected = hash("Bearer " + token);
const docker = new DockerBashRunner(image);
const app = Fastify({ bodyLimit: bashPayloadBytes, forceCloseConnections: true });
app.post("/bash", {
  onRequest: async (request, reply) => {
    if (!timingSafeEqual(hash(request.headers.authorization ?? ""), expected)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  },
}, async (request, reply) => {
  const abort = new AbortController();
  const stop = () => { if (!reply.raw.writableFinished) abort.abort(); };
  reply.raw.once("close", stop);
  try {
    const { files, command, cwd, timeout } = parseBashRequest(request.body);
    return await docker.run(files, command, cwd, timeout, abort.signal);
  } catch {
    return reply.code(400).send({ error: "Bash request could not be completed." });
  } finally {
    reply.raw.removeListener("close", stop);
  }
});
await app.listen({ host: process.env.WORKSPACE_RUNNER_BIND ?? "127.0.0.1", port: Number(process.env.WORKSPACE_RUNNER_PORT ?? 39054) });
process.once("SIGINT", () => { void app.close(); });
process.once("SIGTERM", () => { void app.close(); });
