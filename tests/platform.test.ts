import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { blankAgent } from "../shared/contracts.js";
import { createApp } from "../server/app.js";
import { bootstrap } from "../server/auth.js";
import { Connections } from "../server/connections.js";
import { createDb, migrate } from "../server/db.js";
import { fingerprint } from "../server/providers.js";
import { fixtures } from "./fixtures.js";

const testDatabase = process.env.TEST_DATABASE_URL;

test("canonical fingerprints are stable across object key ordering", () => {
  assert.equal(fingerprint({ outer: { y: 2, a: 1 } }), fingerprint({ outer: { a: 1, y: 2 } }));
  assert.notEqual(fingerprint({ items: [1, 2] }), fingerprint({ items: [2, 1] }));
});

test("the university pilot workflow", { skip: !testDatabase, timeout: 90_000 }, async (t) => {
  const scope = "test_" + randomUUID().replaceAll("-", "");
  const root = createDb(testDatabase);
  await root.query("CREATE SCHEMA " + scope);
  const url = new URL(testDatabase!);
  url.searchParams.set("options", "-c search_path=" + scope + ",public");
  const db = createDb(url.href);
  const fixture = await fixtures();
  const origin = "http://127.0.0.1:3000";
  const connections = new Connections(JSON.stringify({
    primary: { kind: "model", url: fixture.origin + "/primary/v1" },
    backup: { kind: "model", url: fixture.origin + "/backup/v1" },
    external: { kind: "mcp", url: fixture.origin + "/mcp" },
  }));
  let app: Awaited<ReturnType<typeof createApp>>;
  let address = "";
  async function start() {
    app = await createApp({ db, origin, connections, serveWeb: false });
    address = await app.listen({ host: "127.0.0.1", port: 0 });
  }
  t.after(async () => {
    await app?.close();
    await fixture.close();
    await db.end();
    await root.query("DROP SCHEMA " + scope + " CASCADE");
    await root.end();
  });
  await migrate(db);
  await start();
  const password = "Pilot-integration-password!";

  async function request(path: string, method = "GET", body?: unknown, cookie?: string, expected = 200) {
    const mock = await app.inject({
      method, url: "/api" + path, payload: body,
      headers: { origin, ...(cookie ? { cookie } : {}) },
    });
    assert.equal(mock.statusCode, expected, method + " " + path + " " + mock.body);
    return mock;
  }
  async function activate(link: string) {
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
    await request("/activate", "POST", { token, password });
    await request("/activate", "POST", { token, password }, undefined, 400);
  }
  async function login(email: string) {
    const response = await request("/session", "POST", { email, password });
    return response.cookies[0].name + "=" + response.cookies[0].value;
  }
  async function until<T>(work: () => Promise<T>, match: (data: T) => boolean) {
    for (let i = 0; i < 280; i++) {
      const result = await work();
      if (match(result)) return result;
      await delay(40);
    }
    assert.fail("The expected state did not arrive.");
  }

  await activate(await bootstrap(db, "admin@example.edu", origin));
  const admin = await login("admin@example.edu");
  const invite = (await request("/admin/accounts", "POST", { email: "user@example.edu" }, admin)).json();
  await activate(invite.link);
  const user = await login("user@example.edu");
  await request("/admin/audit", "GET", undefined, user, 403);
  const registerModel = async (connection: string) => {
    const response = await request("/admin/models", "POST", {
      connection, label: connection, name: "fixture-model", maxOutput: 256,
      supportsTools: true, supportsImages: true, includeUsage: true, tokenField: "max_tokens",
    }, admin);
    return response.json().id as string;
  };
  const primary = await registerModel("primary");
  const backup = await registerModel("backup");
  const remote = (await request("/admin/mcp", "POST", { label: "Lab tools", connection: "external" }, admin)).json();
  assert.equal((await request("/admin/mcp/" + remote.id + "/sync", "POST", undefined, admin)).json().count, 1);
  const tools = (await request("/admin/tools", "GET", undefined, admin)).json();
  const mcpTool = tools.find((tool: { key: string }) => tool.key.startsWith("mcp:"));
  assert.equal(mcpTool.policy, "approval");
  const skill = (await request("/admin/skills", "POST", {
    markdown: "---\nname: guidance\ndescription: Workspace guidance\n---\nInstructions for the agent.",
    files: [{ path: "references/notes.md", text: "A private reference for the agent." }],
  }, admin)).json();
  const agent = (await request("/admin/agents", "POST", { label: "Test agent" }, admin)).json();
  const base = "/admin/agents/" + agent.id;
  const config = {
    ...blankAgent, label: "Test agent", description: "General-purpose test agent", instructions: "Use the first version.",
    routes: [primary, backup], tools: [{ key: "builtin:current_time" }, { key: mcpTool.key }], skills: [skill.id],
  };
  let revision = 1;
  async function draft(changes = {}) {
    await request(base, "PATCH", { config: { ...config, ...changes }, revision }, admin);
    revision++;
  }
  const publish = async () => (await request(base + "/publish", "POST", undefined, admin)).json();
  const allow = async (allowed: boolean) => request(base + "/access", "PUT", { mode: "selected", userIds: allowed ? [invite.account.id] : [] }, admin);
  async function conversation(owner = user, preview = false) {
    return (await request("/conversations", "POST", { agentId: agent.id, preview }, owner)).json().id as string;
  }
  async function queue(chat: string, text: string, owner = user) {
    const requestId = randomUUID();
    const result = (await request("/conversations/" + chat + "/runs", "POST", { text, requestId }, owner, 202)).json();
    const replay = (await request("/conversations/" + chat + "/runs", "POST", { text, requestId }, owner, 202)).json();
    assert.equal(replay.runId, result.runId);
    return result.runId as string;
  }
  const get = async (run: string, owner = user) => (await request("/runs/" + run, "GET", undefined, owner)).json();
  const waitFor = (run: string, status: string, owner = user) => until(() => get(run, owner), (data) => {
    if (data.status === status) return true;
    if (["completed", "failed", "cancelled", "interrupted"].includes(data.status)) {
      assert.fail("Expected " + status + ", received " + JSON.stringify(data));
    }
    return false;
  });
  const chatDetails = async (chat: string, owner = user) => (await request("/conversations/" + chat, "GET", undefined, owner)).json();
  const answer = async (chat: string, owner = user) => (await chatDetails(chat, owner)).messages.at(-1).content as string;

  await draft();
  const preview = await conversation(admin, true);
  await waitFor(await queue(preview, "preview", admin), "completed", admin);
  assert.match(await answer(preview, admin), /first version/);
  const version1 = await publish();
  assert.deepEqual((await request("/catalog", "GET", undefined, user)).json(), []);
  await allow(true);
  assert.equal((await request("/catalog", "GET", undefined, user)).json()[0].label, "Test agent");
  const chat = await conversation();
  await request("/conversations/" + chat, "GET", undefined, admin, 404);
  await request("/conversations", "POST", { agentId: agent.id, preview: true }, user, 404);

  await waitFor(await queue(chat, "time"), "completed");
  assert.match(await answer(chat), /\d{4}-\d{2}-\d{2}T/);
  assert.ok(fixture.attempts.at(-1)?.messages.some((message) => message.reasoning_content === "Private fixture reasoning for this model call."));
  await waitFor(await queue(chat, "skill"), "completed");
  assert.match(await answer(chat), /Instructions for the agent.*private reference/s);
  assert.ok(fixture.attempts.at(-1)?.messages.some((message) => message.role === "user" && message.content === "time"));
  const newChat = await conversation();
  await waitFor(await queue(newChat, "different conversation"), "completed");
  assert.equal(fixture.attempts.at(-1)?.messages.filter((message) => message.role === "user").length, 1);

  const run = await queue(chat, "write");
  const waiting = await waitFor(run, "waiting");
  assert.deepEqual(waiting.pending.args, { label: "write" });
  assert.deepEqual(fixture.actions, []);
  const controller = new AbortController();
  const live = await fetch(address + "/api/runs/" + run + "/events", { headers: { cookie: user }, signal: controller.signal });
  const reader = live.body!.getReader();
  let replay = "";
  while (!replay.includes('"type":"approval"')) {
    const chunk = await reader.read();
    assert.ok(!chunk.done);
    replay += Buffer.from(chunk.value).toString();
  }
  const cursor = Array.from(replay.matchAll(/^id: (\d+)/gm)).at(-1)?.[1];
  assert.ok(cursor);
  controller.abort();
  await request("/runs/" + run + "/decision", "POST", { approvalId: waiting.pending.id, accept: true }, user);
  await request("/runs/" + run + "/decision", "POST", { approvalId: waiting.pending.id, accept: true }, user, 409);
  const resumed = await fetch(address + "/api/runs/" + run + "/events", { headers: { cookie: user, "last-event-id": cursor } });
  const events = await resumed.text();
  assert.match(events, /"type":"completed"/);
  assert.doesNotMatch(events, /"type":"approval"/);
  assert.doesNotMatch(replay + events, /Private fixture reasoning/);
  assert.deepEqual(fixture.actions, ["write"]);
  assert.match(await answer(chat), /Saved write/);

  await waitFor(await queue(chat, "bad args"), "completed");
  assert.match(await answer(chat), /arguments do not match/);
  const denied = await queue(chat, "write");
  const decline = await waitFor(denied, "waiting");
  await request("/runs/" + denied + "/decision", "POST", { approvalId: decline.pending.id, accept: false }, user);
  await waitFor(denied, "completed");
  assert.match(await answer(chat), /did not authorize/);
  const revoked = await queue(chat, "write");
  const revoke = await waitFor(revoked, "waiting");
  await allow(false);
  await waitFor(revoked, "cancelled");
  await request("/runs/" + revoked + "/decision", "POST", { approvalId: revoke.pending.id, accept: true }, user, 409);
  await allow(true);
  assert.deepEqual(fixture.actions, ["write"]);

  await request("/admin/tools/" + encodeURIComponent(mcpTool.key), "PATCH", { policy: "deny", readOnly: false }, admin);
  await waitFor(await queue(chat, "force denied"), "completed");
  assert.match(await answer(chat), /unavailable or denied by policy/);
  await request("/admin/tools/" + encodeURIComponent(mcpTool.key), "PATCH", { policy: null, readOnly: false }, admin);

  const pinned = await queue(chat, "slow write");
  const approval = await waitFor(pinned, "waiting");
  await draft({ instructions: "Use the second version.", routes: [backup] });
  const version2 = await publish();
  assert.equal(version2.version, 2);
  await app.close();
  await start();
  await request("/runs/" + pinned + "/decision", "POST", { approvalId: approval.pending.id, accept: true }, user);
  await until(async () => fixture.actions.length, (count) => count === 2);
  assert.match(fixture.attempts.at(-1)!.messages[0].content!, /first version/);
  await app.close();
  fixture.release();
  await start();
  const interrupted = await waitFor(pinned, "interrupted");
  assert.equal(interrupted.reason, "action_outcome_unknown");

  await waitFor(await queue(chat, "new version"), "completed");
  assert.match(await answer(chat), /second version/);
  await request(base + "/rollback/" + version1.id, "POST", undefined, admin);
  await waitFor(await queue(chat, "old version"), "completed");
  assert.match(await answer(chat), /first version/);
  assert.deepEqual(fixture.actions, ["write", "slow write"]);

  fixture.changeSchema();
  const drift = await queue(chat, "schema drift");
  const approveDrift = await waitFor(drift, "waiting");
  await request("/runs/" + drift + "/decision", "POST", { approvalId: approveDrift.pending.id, accept: true }, user);
  await waitFor(drift, "completed");
  assert.match(await answer(chat), /schema changed/);
  assert.deepEqual(fixture.actions, ["write", "slow write"]);

  for (const [budget, prompt, reason] of [
    [{ modelCalls: 1 }, "time", "model_call_budget_reached"],
    [{ toolCalls: 0 }, "time", "tool_call_budget_reached"],
    [{ tokens: 1 }, "time", "token_budget_reached"],
    [{ contextBytes: 4096 }, "x".repeat(5000), "context_budget_reached"],
    [{ activeSeconds: 5 }, "timeout", "time_budget_reached"],
  ] as const) {
    await draft({ routes: [backup], tools: [{ key: "builtin:current_time" }], skills: [], budget: { ...blankAgent.budget, ...budget } });
    await publish();
    const extra = await conversation();
    const outcome = await waitFor(await queue(extra, prompt), "failed");
    assert.equal(outcome.reason, reason);
  }
  const stopped = await queue(chat, "cancel");
  await request("/runs/" + stopped + "/cancel", "POST", undefined, user);
  await waitFor(stopped, "cancelled");
  const metadata = (await request("/admin/audit", "GET", undefined, admin)).body;
  assert.match(metadata, /action_outcome_unknown/);
  assert.doesNotMatch(metadata, /A private reference|Fixture answer|Use the first version/);
  await request("/conversations/" + newChat, "DELETE", undefined, user);
  await request("/conversations/" + newChat, "GET", undefined, user, 404);

  const workspaceTools = ["read", "edit", "write", ...(process.env.WORKSPACE_BASH_IMAGE ? ["bash"] : [])];
  await draft({ routes: [backup], tools: workspaceTools.map((name) => ({ key: "builtin:" + name })), skills: [] });
  await publish();
  const project = await conversation();
  const workspace = "/conversations/" + project + "/workspace";
  async function runProject(command: string, confirm: boolean) {
    const execution = await queue(project, command);
    if (confirm) {
      const pending = await waitFor(execution, "waiting");
      if (command === "project write") assert.deepEqual((await request(workspace, "GET", undefined, user)).json(), []);
      await request("/runs/" + execution + "/decision", "POST", { approvalId: pending.pending.id, accept: true }, user);
    }
    await waitFor(execution, "completed");
  }
  await runProject("project write", true);
  await runProject("project edit", true);
  await runProject("project read", false);
  assert.match(await answer(project), /2\tconsole\.log\(value\);/);
  const download = (file: string) => workspace + "/file?path=" + encodeURIComponent(file);
  assert.match((await request(download("src/main.js"), "GET", undefined, user)).body, /value = 'new'/);
  await request(workspace, "GET", undefined, admin, 404);
  await request(download("../src/main.js"), "GET", undefined, user, 400);
  if (process.env.WORKSPACE_BASH_IMAGE) {
    await runProject("project bash", true);
    assert.match(await answer(project), /Exit code 0.*src\/main\.js/s);
    assert.equal((await request(download("report.txt"), "GET", undefined, user)).body.trim(), "new");
  }
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ9sAAAAASUVORK5CYII=";
  await request(workspace, "POST", [{ path: "preview.png", data: image }], user);
  const previewFile = await request(download("preview.png") + "&preview=true", "GET", undefined, user);
  assert.equal(previewFile.headers["content-type"], "image/png");
  assert.deepEqual(previewFile.rawPayload, Buffer.from(image, "base64"));
  await runProject("project image", false);
  assert.match(JSON.stringify(fixture.attempts.at(-1)?.messages), /data:image\/png;base64,/);

  const teacherInvite = (await request("/admin/accounts", "POST", { email: "teacher@example.edu", role: "teacher" }, admin)).json();
  await activate(teacherInvite.link);
  const teacher = await login("teacher@example.edu");
  await request("/admin/courses", "GET", undefined, teacher, 403);
  await request("/teacher/agents", "GET", undefined, user, 403);
  await request("/teacher/agents/" + agent.id + "/publish", "POST", undefined, teacher, 404);
  const teachingAgent = (await request("/teacher/agents", "POST", { label: "Course assistant" }, teacher)).json();
  const teacherAgentPath = "/teacher/agents/" + teachingAgent.id;
  const teachingConfig = { ...blankAgent, label: "Course assistant", instructions: "Use course tools when asked.", routes: [backup],
    tools: [{ key: "builtin:moodle" }, { key: "builtin:course_insights" }] };
  await request(teacherAgentPath, "PATCH", { revision: 1, config: teachingConfig }, teacher);
  await request(teacherAgentPath + "/publish", "POST", undefined, teacher);
  const teachingCourse = { title: "Data Structures", teacherIds: [teacherInvite.account.id], studentIds: [invite.account.id],
    agentIds: [teachingAgent.id], moodleId: "algorithms" };
  const { id: course } = (await request("/admin/courses", "POST", teachingCourse, admin)).json();
  const { id: otherCourse } = (await request("/admin/courses", "POST", { ...teachingCourse, title: "Another subject", teacherIds: [], studentIds: [] }, admin)).json();
  assert.equal((await request("/courses", "GET", undefined, user)).json()[0].id, course);
  assert.deepEqual((await request("/calendar", "GET", undefined, user)).json().courses.map(({ id }: { id: string }) => id), ["algorithms"]);
  await request("/conversations", "POST", { agentId: teachingAgent.id, courseId: otherCourse }, user, 404);
  await request("/conversations", "POST", { agentId: teachingAgent.id }, user, 404);
  const { id: courseChat } = (await request("/conversations", "POST", { agentId: teachingAgent.id, courseId: course }, user)).json();
  await waitFor(await queue(courseChat, "moodle sample"), "completed");
  assert.match(await answer(courseChat), /Lab 2 deadline: Recursion/);
  const report = "/teacher/subjects/" + course + "/insights";
  await request(report, "GET", undefined, user, 403);
  await request("/teacher/subjects/" + otherCourse + "/insights", "GET", undefined, teacher, 404);
  await request(report, "POST", undefined, teacher, 400);
  await request("/admin/course-analysis", "PUT", { modelId: backup }, admin);
  const analysis = (await request(report, "POST", undefined, teacher)).json();
  assert.equal(analysis.updated, 1);
  assert.equal(analysis.report.analyzedChats, 1);
  assert.deepEqual(analysis.report.topics, [{ topic: "Recursion", conversations: 1 }]);
  assert.equal((await request(report, "POST", undefined, teacher)).json().updated, 0);
  const { id: coach } = (await request("/conversations", "POST", { agentId: teachingAgent.id }, teacher)).json();
  await waitFor(await queue(coach, "course report " + course, teacher), "completed", teacher);
  assert.match(await answer(coach, teacher), /Missing stopping condition/);
  await waitFor(await queue(courseChat, "course report " + course), "completed");
  assert.doesNotMatch(await answer(courseChat), /Missing stopping condition/);
  await request("/admin/courses/" + course, "PUT", { ...teachingCourse, studentIds: [] }, admin);
  assert.equal((await request(report, "GET", undefined, teacher)).json().analyzedChats, 0);
  assert.equal((await chatDetails(courseChat)).canRun, false);
  const teacherModelSpec = {
    connection: "backup", label: "Teacher's model", name: "teacher-fixture", maxOutput: 256,
    supportsTools: true, includeUsage: true, tokenField: "max_tokens",
  };
  const ownModel = (await request("/teacher/models", "POST", teacherModelSpec, teacher)).json();
  await request("/teacher/models/" + backup, "PATCH", { enabled: false }, teacher, 404);
  await request("/teacher/models/" + backup, "DELETE", undefined, teacher, 404);
  const visibleModels = (await request("/teacher/models", "GET", undefined, teacher)).json();
  assert.equal(visibleModels.find(({ id }: { id: string }) => id === ownModel.id).canManage, true);
  assert.equal(visibleModels.find(({ id }: { id: string }) => id === backup).canManage, false);
  await request("/teacher/models/" + ownModel.id, "PATCH", { spec: { ...teacherModelSpec, label: "Edited model" } }, teacher);
  await request("/teacher/models/" + ownModel.id, "PATCH", { enabled: false }, teacher);
  await request("/teacher/models/" + ownModel.id, "PATCH", { enabled: true }, teacher);
  await request(teacherAgentPath, "PATCH", { revision: 2, config: { ...teachingConfig, routes: [ownModel.id] } }, teacher);
  await request("/teacher/models/" + ownModel.id, "DELETE", undefined, teacher, 409);
  await request(teacherAgentPath + "/publish", "POST", undefined, teacher);
  await request(teacherAgentPath, "PATCH", { revision: 3, config: teachingConfig }, teacher);
  await request("/teacher/models/" + ownModel.id, "DELETE", undefined, teacher, 409);
  await request(teacherAgentPath, "DELETE", undefined, teacher);
  assert.equal((await chatDetails(coach, teacher)).canRun, false);
  assert.match(await answer(coach, teacher), /Missing stopping condition/);
  await request(teacherAgentPath, "GET", undefined, teacher, 404);
  assert.ok((await request("/teacher/models", "GET", undefined, teacher)).json().some(({ id }: { id: string }) => id === ownModel.id));
  await request("/teacher/models/" + ownModel.id, "DELETE", undefined, teacher);
  assert.ok(!(await request("/teacher/models", "GET", undefined, teacher)).json().some(({ id }: { id: string }) => id === ownModel.id));
  await request("/admin/accounts/" + invite.account.id, "PATCH", { active: false }, admin);
  assert.equal((await request("/session", "GET", undefined, user)).json().user, null);
});
