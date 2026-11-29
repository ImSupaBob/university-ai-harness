import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Fastify, { type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { ZodError } from "zod";
import { terminalStatus } from "../shared/run-status.js";
import { Auth } from "./auth.js";
import { Catalog, effectivePolicy, teachingTools } from "./catalog.js";
import { Connections } from "./connections.js";
import { migrate, type Database, type Tx } from "./db.js";
import { Engine, Worker } from "./engine.js";
import { HttpError, invalid } from "./http-errors.js";
import { readMoodle } from "./moodle.js";
import { Courses } from "./courses.js";
import { Insights } from "./insights.js";
import { Runs } from "./runs.js";
import { Workspace } from "./workspace.js";
import { bashPayloadBytes, bashRunnerFromEnvironment } from "./workspace-bash.js";

const path = (request: FastifyRequest, key = "id") => (request.params as Record<string, string>)[key];
const cwd = process.cwd();

export async function createApp(options: { db: Database; origin: string; connections?: Connections; serveWeb?: boolean; logger?: boolean; trustedProxies?: string[] }) {
  const { db } = options;
  const origin = new URL(options.origin).origin;
  const logs = new Fastify.LogController({ disableRequestLogging: true });
  const app = Fastify({
    logger: options.logger ?? false, bodyLimit: 1_048_576, forceCloseConnections: true,
    logController: logs, trustProxy: options.trustedProxies?.length ? options.trustedProxies : false,
  });
  const connections = options.connections ?? new Connections();
  const catalog = new Catalog(db, connections);
  const courses = new Courses(db);
  const insights = new Insights(db, catalog);
  const auth = new Auth(db, origin);
  const runs = new Runs(db, catalog);
  const workspace = new Workspace(db, bashRunnerFromEnvironment());
  const worker = new Worker(runs, new Engine(catalog, runs, workspace, insights), () => app.log.error("Run worker operation failed"));
  let lock: Tx | undefined;
  app.addHook("onClose", async () => {
    await worker.stop();
    lock?.release(true);
    lock = undefined;
  });
  function workerRevocations() {
    return runs.removeRevoked().then((stopped) => stopped.forEach((run) => worker.abort(run)));
  }

  await app.register(cookie);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer")
      .header("content-security-policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (request.url.startsWith("/api/")) reply.header("cache-control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.origin !== origin) {
      throw new HttpError(403, "invalid_origin", "The request did not originate from this application.");
    }
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      const message = error.issues.map((issue) => (issue.path.length ? issue.path.join(".") + " — " : "") + issue.message).join("; ");
      return reply.code(400).send({ error: message, code: "invalid_request" });
    }
    if (error instanceof HttpError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: "The request could not be processed.", code: "invalid_request" });
    app.log.error({ code: (error as { code?: string }).code }, "Request failed");
    return reply.code(500).send({ error: "An internal error occurred.", code: "internal_error" });
  });

  app.get("/healthz", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });
  app.get("/api/session", async (request) => ({ user: await auth.current(request) }));
  app.post("/api/session", (request, reply) => auth.login(request, reply));
  app.delete("/api/session", (request, reply) => auth.logout(request, reply));
  app.post("/api/activate", (request) => auth.activate(request));

  app.get("/api/catalog", async (request) => catalog.published(await auth.require(request)));
  app.get("/api/courses", async (request) => courses.listFor(await auth.require(request)));
  app.get("/api/calendar", async (request) => {
    const user = await auth.require(request);
    const linked = await courses.moodleIds(user.id);
    const data = readMoodle();
    return linked.length ? {
      ...data, courses: data.courses.filter(({ id }) => linked.includes(id)),
      events: data.events.filter(({ courseId }) => linked.includes(courseId)),
    } : data;
  });
  app.get("/api/conversations", async (request) => {
    const user = await auth.require(request);
    const preview = (request.query as { preview?: string }).preview === "true";
    if (preview && user.role !== "admin" && user.role !== "teacher") throw new HttpError(403, "forbidden", "Agent editing access is required.");
    return runs.conversations(user, preview);
  });
  app.post("/api/conversations", async (request) => runs.createConversation(await auth.require(request), request.body));
  app.get("/api/conversations/:id", async (request) => runs.conversation(await auth.require(request), path(request)));
  app.get("/api/conversations/:id/workspace", async (request) => workspace.list(await auth.require(request), path(request)));
  app.post("/api/conversations/:id/workspace", { bodyLimit: bashPayloadBytes }, async (request) =>
    workspace.upload(await auth.require(request), path(request), request.body));
  app.get("/api/conversations/:id/workspace/file", async (request, reply) => {
    const query = request.query as { path?: string; preview?: string };
    const file = await workspace.download(await auth.require(request), path(request), query.path);
    if (query.preview === "true" && file.mime) return reply.type(file.mime).send(file.bytes);
    const filename = encodeURIComponent(file.path.split("/").at(-1)!).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16));
    return reply.type("application/octet-stream").header("content-disposition", "attachment; filename*=UTF-8''" + filename).send(file.bytes);
  });
  app.delete("/api/conversations/:id", async (request) => {
    (await runs.deleteConversation(await auth.require(request), path(request))).forEach((run) => worker.abort(run));
    return { ok: true };
  });
  app.post("/api/conversations/:id/runs", async (request, reply) => {
    const result = await runs.queue(await auth.require(request), path(request), request.body);
    worker.wake();
    return reply.code(202).send(result);
  });
  app.get("/api/runs/:id", async (request) => runs.get(await auth.require(request), path(request)));
  app.post("/api/runs/:id/decision", async (request) => {
    const result = await runs.decide(await auth.require(request), path(request), request.body);
    worker.wake();
    return result;
  });
  app.post("/api/runs/:id/cancel", async (request) => {
    const run = await runs.get(await auth.require(request), path(request));
    if (await runs.finish(run.id, "cancelled", "user_cancelled")) worker.abort(run.id);
    return { ok: true };
  });
  const streams = new Map<string, number>();
  app.get("/api/runs/:id/events", async (request, reply) => {
    const user = await auth.require(request);
    let cursor = request.headers["last-event-id"] ?? (request.query as { after?: string }).after ?? "0";
    if (typeof cursor !== "string" || !/^\d{1,18}$/.test(cursor)) throw invalid("Invalid event cursor.");
    const run = await runs.get(user, path(request));
    if ((streams.get(user.id) ?? 0) >= 5) throw new HttpError(429, "too_many_streams", "Close another chat tab and retry.");
    streams.set(user.id, (streams.get(user.id) ?? 0) + 1);
    const response = reply.raw;
    reply.hijack();
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no",
      "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    });
    const disconnected = new AbortController();
    response.once("close", () => disconnected.abort());
    response.write(": connected\n\n");
    let heartbeat = Date.now();
    try {
      while (!disconnected.signal.aborted) {
        if (!await auth.current(request)) break;
        const latest = await runs.get(user, run.id);
        const batch = await runs.events(run.id, cursor);
        for (const item of batch) {
          cursor = item.seq;
          response.write("id: " + cursor + "\ndata: " + JSON.stringify(item) + "\n\n");
        }
        if (batch.length < 200 && terminalStatus.includes(latest.status)) {
          response.write("event: end\ndata: {}\n\n");
          break;
        }
        if (Date.now() - heartbeat > 10000) {
          response.write(": heartbeat\n\n");
          heartbeat = Date.now();
        }
        if (batch.length < 200) await delay(250, undefined, { signal: disconnected.signal });
      }
    } catch (error) {
      if (!disconnected.signal.aborted && !(error instanceof HttpError)) app.log.warn("Run event stream ended unexpectedly");
    } finally {
      const remaining = (streams.get(user.id) ?? 1) - 1;
      if (remaining) streams.set(user.id, remaining);
      else streams.delete(user.id);
      response.end();
    }
  });

  const toolList = async () => (await catalog.tools()).map(({ key, label, description, read_only, policy, enabled, ...tool }) => ({
    key, label, description, readOnly: read_only, enabled, override: policy,
    policy: effectivePolicy({ key, label, description, read_only, policy, enabled, ...tool }),
  }));
  const requireTeacher = async (request: FastifyRequest) => {
    const user = await auth.require(request);
    if (user.role !== "teacher") throw new HttpError(403, "forbidden", "Teacher access is required.");
    return user;
  };
  await app.register(async (teacher) => {
    const owner = async (request: FastifyRequest) => {
      const user = await requireTeacher(request);
      await catalog.requireOwnedAgent(user.id, path(request));
      return user;
    };
    teacher.get("/connections", async (request) => {
      await requireTeacher(request);
      return connections.list().filter(({ kind }) => kind === "model");
    });
    teacher.get("/models", async (request) => {
      const user = await requireTeacher(request);
      return (await catalog.models(db, user.id)).map(({ ownerId, ...model }) => ({ ...model, canManage: ownerId === user.id }));
    });
    teacher.post("/models", async (request) => catalog.addModel((await requireTeacher(request)).id, request.body, true));
    teacher.patch("/models/:id", async (request) => catalog.setModel((await requireTeacher(request)).id, path(request), request.body, true));
    teacher.delete("/models/:id", async (request) => catalog.archiveModel((await requireTeacher(request)).id, path(request)));
    teacher.get("/tools", async (request) => { await requireTeacher(request); return (await toolList()).filter(({ key }) => teachingTools.has(key)); });
    teacher.get("/agents", async (request) => catalog.adminAgents((await requireTeacher(request)).id));
    teacher.get("/recommendation-agents", async (request) => catalog.recommendationAgents((await requireTeacher(request)).id));
    teacher.get("/subjects/:id/insights", async (request) => insights.report((await requireTeacher(request)).id, path(request)));
    teacher.post("/subjects/:id/insights", async (request) => insights.refresh((await requireTeacher(request)).id, path(request)));
    teacher.post("/agents", async (request) => catalog.createAgent((await requireTeacher(request)).id, request.body, true));
    teacher.get("/agents/:id", async (request) => { await owner(request); return catalog.agentDetails(path(request)); });
    teacher.post("/agents/:id/publish", async (request) => catalog.publish((await owner(request)).id, path(request), true));
    teacher.patch("/agents/:id", async (request) => catalog.saveDraft((await owner(request)).id, path(request), request.body, true));
    teacher.delete("/agents/:id", async (request) => {
      const result = await catalog.archiveAgent((await requireTeacher(request)).id, path(request));
      await workerRevocations();
      return result;
    });
  }, { prefix: "/api/teacher" });

  await app.register(async (admin) => {
    admin.addHook("preHandler", (request) => auth.require(request, true).then(() => {}));
    const actor = async (request: FastifyRequest) => (await auth.require(request, true)).id;
    admin.get("/accounts", () => auth.list());
    admin.get("/courses", () => courses.adminList());
    admin.get("/course-analysis", () => insights.settings());
    admin.put("/course-analysis", async (request) => insights.setModel(await actor(request), request.body));
    admin.get("/moodle", () => readMoodle());
    admin.post("/courses", async (request) => courses.save(await actor(request), request.body));
    admin.put("/courses/:id", async (request) => {
      const saved = await courses.save(await actor(request), request.body, path(request));
      await workerRevocations();
      return saved;
    });
    admin.post("/accounts", async (request) => auth.invite(await auth.require(request, true), request.body));
    admin.post("/accounts/:id/reset", async (request) => auth.reset(await auth.require(request, true), path(request)));
    admin.patch("/accounts/:id", async (request) => {
      const result = await auth.setActive(await auth.require(request, true), path(request), request.body);
      await workerRevocations();
      return result;
    });
    admin.get("/connections", () => connections.list());
    admin.get("/models", () => catalog.models());
    admin.post("/models", async (request) => catalog.addModel(await actor(request), request.body));
    admin.patch("/models/:id", async (request) => catalog.setModel(await actor(request), path(request), request.body));
    admin.get("/mcp", () => catalog.servers());
    admin.post("/mcp", async (request) => catalog.addServer(await actor(request), request.body));
    admin.patch("/mcp/:id", async (request) => catalog.setServer(await actor(request), path(request), request.body));
    admin.post("/mcp/:id/sync", async (request) => catalog.syncServer(await actor(request), path(request)));
    admin.get("/tools", toolList);
    admin.patch("/tools/:key", async (request) => catalog.setTool(await actor(request), path(request, "key"), request.body));
    admin.get("/skills", () => catalog.skills());
    admin.post("/skills", async (request) => catalog.addSkill(await actor(request), request.body));
    admin.get("/agents", () => catalog.adminAgents());
    admin.post("/agents", async (request) => catalog.createAgent(await actor(request), request.body));
    admin.get("/agents/:id", async (request) => catalog.agentDetails(path(request)));
    admin.patch("/agents/:id", async (request) => catalog.saveDraft(await actor(request), path(request), request.body));
    admin.post("/agents/:id/publish", async (request) => catalog.publish(await actor(request), path(request)));
    admin.post("/agents/:id/rollback/:version", async (request) => catalog.rollback(await actor(request), path(request), path(request, "version")));
    admin.put("/agents/:id/access", async (request) => {
      const result = await catalog.setAccess(await actor(request), path(request), request.body);
      await workerRevocations();
      return result;
    });
    admin.get("/audit", async () => (await db.query("SELECT id,actor_id,entity_id,action,data,created_at FROM audit ORDER BY id DESC LIMIT 100")).rows);
  }, { prefix: "/api/admin" });

  if (options.serveWeb !== false) {
    const directory = resolve(cwd, "dist/web");
    const index = await readFile(resolve(directory, "index.html"));
    for (const name of await readdir(resolve(directory, "assets"))) {
      const content = await readFile(resolve(directory, "assets", name));
      const type = name.endsWith(".css") ? "text/css; charset=utf-8"
        : name.endsWith(".woff2") ? "font/woff2" : "text/javascript; charset=utf-8";
      app.get("/assets/" + name, (_request, reply) => reply.type(type).header("cache-control", "public,max-age=31536000,immutable").send(content));
    }
    for (const route of ["/", "/activate", "/chat", "/chat/:id", "/calendar", "/statistics", "/teacher/questions", "/teacher/agents", "/teacher/agents/:id", "/admin", "/admin/:page", "/admin/agents/:id"]) {
      app.get(route, (_request, reply) => reply.type("text/html; charset=utf-8").header("cache-control", "no-cache").send(index));
    }
  }
  await app.ready();
  try {
    await migrate(db);
    lock = await db.connect();
    const { rows: [{ locked }] } = await lock.query("SELECT pg_try_advisory_lock(4216074) AS locked");
    if (!locked) throw new Error("A harness worker is already connected to this database.");
    await catalog.seed(!!workspace.bash);
    await runs.recover();
  } catch (error) {
    await app.close();
    throw error;
  }
  worker.start();
  return app;
}
