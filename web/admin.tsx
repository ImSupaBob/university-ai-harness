import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { blankAgent } from "../shared/agent-defaults.js";
import type { Account, AgentConfig, CourseAdmin, ModelProfile, ModelSpec, Policy, SkillSummary, ToolSummary } from "../shared/contracts.js";
import type { MoodleData } from "../shared/moodle.js";
import { api, displayDate, errorText } from "./api";
import type { ConversationSummary } from "./chat";
import { Empty, Field, Heading, Link, Notice, Panel, navigate } from "./ui";

type AgentSummary = { id: string; label: string; published_id: string | null; version: number | null; modelLabel: string | null; toolCount: number };
type AgentDetails = AgentSummary & {
  draft: AgentConfig; draft_revision: number;
  access: { mode: "all" | "selected"; userIds: string[] };
  versions: { id: string; version: number; label: string; created_at: string }[];
};
type Connection = { id: string; kind: "model" | "mcp"; origin: string };
type TeachingModel = ModelProfile & { canManage: boolean };
type Remote = { id: string; label: string; connection: string; enabled: boolean };
type Tool = ToolSummary & { override: Policy | null };
type AuditItem = { id: string; actor_id: string | null; entity_id: string; action: string; data: object; created_at: string };

const sections = [
  ["/admin", "Agents"], ["/admin/models", "Models"], ["/admin/tools", "Tools & MCP"],
  ["/admin/skills", "Skills"], ["/admin/accounts", "Accounts"], ["/admin/courses", "Subjects"], ["/admin/audit", "Audit log"],
];
const policyLabel: Record<Policy, string> = { allow: "Allow", approval: "Require approval", deny: "Deny" };

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function execute(work: () => Promise<void>, success = "") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
      setMessage(success);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  const feedback = <>{error && <Notice kind="error">{error}</Notice>}{message && <Notice kind="success">{message}</Notice>}</>;
  return { execute, busy, feedback };
}

function useResource<T>(path: string | null) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  async function reload() { if (path) setValue(await api<T>(path)); }
  useEffect(() => {
    if (!path) return;
    let active = true;
    void api<T>(path).then((result) => { if (active) setValue(result); })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [path]);
  return { value, error, reload };
}

function Resource({ value, error, children }: { value: unknown; error: string; children: ReactNode }) {
  if (error) return <Notice kind="error">{error}</Notice>;
  return value === null ? <Notice>Loading…</Notice> : children;
}

function Agents() {
  const base = "/admin/agents";
  const rows = useResource<AgentSummary[]>(base);
  const action = useAction();
  const [name, setName] = useState("");
  function create(event: FormEvent) {
    event.preventDefault();
    void action.execute(async () => {
      const agent = await api<AgentSummary>(base, "POST", { label: name });
      navigate(base + "/" + agent.id);
    });
  }
  return <>
    <Heading title="Agents" text="Configure and publish the agents available in your workspace." />
    {action.feedback}
    <Panel title="Create agent"><form className="inline-form" onSubmit={create}>
      <Field label="Agent name"><input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></Field>
      <button className="primary" disabled={action.busy}>Create agent</button>
    </form></Panel>
    <Resource {...rows}>
      {rows.value?.length ? <Panel title="All agents"><ul className="list">{rows.value.map((agent) =>
        <li key={agent.id}><Link href={base + "/" + agent.id}><strong>{agent.label}</strong><span className={"pill " + (agent.version ? "green" : "")}>{agent.version ? "Published v" + agent.version : "Draft"}</span></Link></li>
      )}</ul></Panel> : <Empty title="No agents yet" text="Create an agent to open its configuration." />}
    </Resource>
  </>;
}

function AgentEditor({ id, teaching = false }: { id?: string; teaching?: boolean }) {
  const area = teaching ? "/teacher" : "/admin";
  const agentsPath = area + "/agents";
  const base = agentsPath + "/" + id;
  const resource = useResource<AgentDetails>(id ? base : null);
  const models = useResource<ModelProfile[]>(area + "/models");
  const tools = useResource<Tool[]>(area + "/tools");
  const skills = useResource<SkillSummary[]>(teaching ? null : "/admin/skills");
  const accounts = useResource<Account[]>(teaching ? null : "/admin/accounts");
  const [draft, setDraft] = useState<AgentConfig | null>(() => id ? null : { ...blankAgent, label: "" });
  const [access, setAccess] = useState<AgentDetails["access"] | null>(null);
  const [route, setRoute] = useState("");
  const [version, setVersion] = useState("");
  const [tab, setTab] = useState<"general" | "tools">("general");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const action = useAction();
  const savedRevision = resource.value?.draft_revision;
  useEffect(() => {
    if (resource.value) setDraft(resource.value.draft);
  }, [savedRevision]);
  useEffect(() => {
    if (resource.value) setAccess((current) => current ?? resource.value!.access);
  }, [resource.value]);
  const details = resource.value;
  if (!draft || (id && !details)) return <Resource {...resource}>{null}</Resource>;
  const config = draft;
  const permissions = access;
  const update = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) => setDraft((previous) => previous && ({ ...previous, [key]: value }));
  const current = details?.versions.find((entry) => entry.id === details.published_id);
  const dirty = !details || JSON.stringify(config) !== JSON.stringify(details.draft);

  function save(work: "save" | "preview" | "publish") {
    void action.execute(async () => {
      if (!id || !details) {
        await api(agentsPath, "POST", { label: config.label, config });
        navigate(agentsPath);
        return;
      }
      try {
        if (dirty) await api(base, "PATCH", { config, revision: details.draft_revision });
        if (work === "preview") {
          const result = await api<ConversationSummary>("/conversations", "POST", { agentId: id, preview: true });
          navigate("/chat/" + result.id);
          return;
        }
        if (work === "publish") await api(base + "/publish", "POST");
      } finally {
        await resource.reload();
      }
    }, work === "save" ? "Draft saved." : work === "publish" ? "Agent published." : "");
  }
  function move(index: number, offset: number) {
    const routes = [...config.routes];
    [routes[index], routes[index + offset]] = [routes[index + offset], routes[index]];
    update("routes", routes);
  }
  const runActions = <>
      <span className={"pill " + (current ? "green" : "")}>{current ? "Published v" + current.version : "Draft"}</span>
      <button disabled={action.busy} onClick={() => save("preview")}>Test in chat</button>
      <button className="primary" disabled={action.busy} onClick={() => save("publish")}>Publish version</button>
  </>;
  const editor = <>
    {action.feedback}
    {teaching && <nav className="harness-tabs" aria-label="Agent configuration">
      <button type="button" aria-pressed={tab === "general"} onClick={() => setTab("general")}>General</button>
      <button type="button" aria-pressed={tab === "tools"} onClick={() => setTab("tools")}>Tools</button>
    </nav>}
    <form className="stack" onSubmit={(event) => { event.preventDefault(); save("save"); }} onInvalid={(event) => {
      if (!teaching || tab === "general") return;
      event.preventDefault();
      const input = event.target as HTMLInputElement;
      setTab("general");
      requestAnimationFrame(() => input.reportValidity());
    }}>
      <div className="stack" hidden={teaching && tab !== "general"}>
        <Field label="Name"><input value={config.label} onChange={(event) => update("label", event.target.value)} maxLength={100} required /></Field>
        <Field label="Catalog description"><input value={config.description} onChange={(event) => update("description", event.target.value)} maxLength={280} /></Field>
        <Field label="Model instructions"><textarea rows={6} value={config.instructions} onChange={(event) => update("instructions", event.target.value)} maxLength={20000} /></Field>
        {!id ? <Resource {...models}><Field label="Model">
          <select value={config.routes[0] ?? ""} required onChange={(event) => update("routes", event.target.value ? [event.target.value] : [])}>
            <option value="">Choose a model</option>
            {models.value?.filter(({ enabled }) => enabled).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
          </select>
        </Field></Resource> : <fieldset><legend>Model routing</legend>
          <p className="muted">The first compatible model has priority.</p>
          <Resource {...models}>
            <ol className="settings-list">{config.routes.map((modelId, index) =>
              <li className="setting" key={modelId}><strong>{models.value?.find(({ id }) => id === modelId)?.label ?? "Unavailable model"}</strong>
                <div className="actions">
                  <button type="button" onClick={() => move(index, -1)} disabled={!index} aria-label={"Move route " + (index + 1) + " up"}>↑</button>
                  <button type="button" onClick={() => move(index, 1)} disabled={index === config.routes.length - 1} aria-label={"Move route " + (index + 1) + " down"}>↓</button>
                  <button type="button" onClick={() => update("routes", config.routes.filter((id) => id !== modelId))}>Remove</button>
                </div>
              </li>)}
            </ol>
            <div className="inline-form">
              <Field label="Available models"><select value={route} onChange={(event) => setRoute(event.target.value)}>
                <option value="">Choose a model</option>
                {models.value?.filter(({ id, enabled }) => enabled && !config.routes.includes(id)).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select></Field>
              <button type="button" disabled={!route || config.routes.length >= 8} onClick={() => { update("routes", [...config.routes, route]); setRoute(""); }}>Add to route</button>
            </div>
            {!models.value?.length && <p>{teaching ? "Ask your administrator for an available model." : <><Link href="/admin/models">Register a model</Link> to build the route.</>}</p>}
          </Resource>
        </fieldset>}
      </div>
        <fieldset hidden={teaching && tab !== "tools"}><legend>Tools and policies</legend>
          <Resource {...tools}>
            <ul className="settings-list">{tools.value?.map((tool) => {
              const selected = config.tools.find((entry) => entry.key === tool.key);
              return <li className="setting" key={tool.key}>
                <label className="check"><input type="checkbox" disabled={!tool.enabled && !selected} checked={!!selected} onChange={(event) =>
                  update("tools", event.target.checked ? [...config.tools, { key: tool.key }] : config.tools.filter((entry) => entry.key !== tool.key))} />
                  <span>{tool.label}<small>Workspace policy · {policyLabel[tool.policy]}</small></span>
                </label>
                {selected && <select aria-label={"Agent policy for " + tool.label} value={selected.policy ?? ""} onChange={(event) =>
                  update("tools", config.tools.map((entry) => entry.key === tool.key ? { ...entry, policy: (event.target.value || undefined) as Policy | undefined } : entry))}>
                  <option value="">Use workspace policy</option>
                  {Object.entries(policyLabel).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
                </select>}
              </li>;
            })}</ul>
          </Resource>
        </fieldset>
        {!teaching && <fieldset><legend>Skills</legend>
          <Resource {...skills}>
            {skills.value?.length ? <ul className="settings-list">{skills.value.map((skill) => <li className="setting" key={skill.id}>
              <label className="check"><input type="checkbox" checked={config.skills.includes(skill.id)} onChange={(event) =>
                update("skills", event.target.checked ? [...config.skills.filter((id) => !skills.value?.some((s) => s.id === id && s.name === skill.name)), skill.id] : config.skills.filter((id) => id !== skill.id))} />
                <span>{skill.name} · v{skill.revision}<small>{skill.description}</small></span>
              </label>
            </li>)}</ul> : <p>Import a Skill in <Link href="/admin/skills">Skills</Link> to attach it.</p>}
          </Resource>
        </fieldset>}
        <fieldset hidden={teaching && tab !== "general"}><legend>Run budget</legend>
          <div className="fields-grid">
            {([
              ["tokens", "Generated tokens", 1, 4096], ["modelCalls", "Model attempts", 1, 6], ["toolCalls", "Tool calls", 0, 6],
              ["activeSeconds", "Active seconds", 5, 120], ["contextBytes", "Context bytes", 4096, 131072],
            ] as const).map(([key, title, min, max]) => <Field key={key} label={title}>
              <input type="number" min={min} max={max} value={Number.isNaN(config.budget[key]) ? "" : config.budget[key]} required onChange={(event) => update("budget", { ...config.budget, [key]: event.target.valueAsNumber })} />
            </Field>)}
          </div>
        </fieldset>
      <div className={teaching ? "harness-modal-actions" : "actions"}>
        {teaching && id && <button type="button" className="harness-delete" disabled={action.busy}
          aria-expanded={confirmDelete} onClick={() => setConfirmDelete(!confirmDelete)}>Delete agent</button>}
        {teaching && <Link href={agentsPath} className="button">Cancel</Link>}
        <button className="primary" disabled={action.busy || !dirty || !config.label.trim() || (!id && !config.routes.length)}>{id ? "Save draft" : "Save agent"}</button>
      </div>
    </form>
    {confirmDelete && <div className="notice warning">
      <p>Delete this agent? Existing chats and models will be kept.</p>
      <div className="actions">
        <button type="button" onClick={() => setConfirmDelete(false)} disabled={action.busy}>Keep agent</button>
        <button type="button" className="danger" disabled={action.busy} onClick={() => void action.execute(async () => {
          await api(base, "DELETE");
          navigate(agentsPath);
        })}>Confirm deletion</button>
      </div>
    </div>}
  </>;
  if (teaching) return <div className="harness-editor">
    {id && <div className="actions harness-version">{runActions}</div>}
    {editor}
  </div>;
  return <>
    <Link className="back" href="/admin">← All agents</Link>
    {details && <Heading title={details.draft.label} actions={runActions} />}
    <Panel title="Agent configuration">{editor}</Panel>
    {permissions && <Panel title="Access">
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void action.execute(async () => { await api(base + "/access", "PUT", permissions); }, "Access saved.");
      }}>
        <Field label="Who can start this agent?"><select value={permissions.mode} onChange={(event) => setAccess({ ...permissions, mode: event.target.value as AgentDetails["access"]["mode"] })}>
          <option value="selected">Selected accounts</option><option value="all">All active accounts</option>
        </select></Field>
        {permissions.mode === "selected" && <Resource {...accounts}><ul className="settings-list">
          {accounts.value?.map((entry) => <li key={entry.id} className="setting"><label className="check">
            <input type="checkbox" checked={permissions.userIds.includes(entry.id)} onChange={(event) => setAccess({ ...permissions, userIds: event.target.checked ? [...permissions.userIds, entry.id] : permissions.userIds.filter((id) => id !== entry.id) })} />
            {entry.email}{!entry.active && " (blocked)"}
          </label></li>)}
        </ul></Resource>}
        <div><button disabled={action.busy}>Save access</button></div>
      </form>
    </Panel>}
    {details && <Panel title="Published versions">
      {details.versions.length ? <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        void action.execute(async () => {
          await api(base + "/rollback/" + version, "POST");
          setVersion("");
          await resource.reload();
        }, "Published version restored.");
      }}>
        <Field label="Restore a version"><select value={version} onChange={(event) => setVersion(event.target.value)}>
          <option value="">Choose a version</option>
          {details.versions.map((entry) => <option key={entry.id} value={entry.id} disabled={entry.id === details.published_id}>v{entry.version} · {entry.label} · {displayDate(entry.created_at)}{entry.id === details.published_id ? " (current)" : ""}</option>)}
        </select></Field>
        <button disabled={!version || action.busy}>Restore version</button>
      </form> : <p>No versions published yet.</p>}
    </Panel>}
  </>;
}

function Accounts() {
  const rows = useResource<Account[]>("/admin/accounts");
  const action = useAction();
  const [address, setAddress] = useState("");
  const [role, setRole] = useState<"student" | "teacher">("student");
  const [link, setLink] = useState("");
  return <>
    <Heading title="Accounts" text="Invite users and manage their workspace access." />
    {action.feedback}
    <Panel title="Invite a user">
      <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        void action.execute(async () => {
          const result = await api<{ link: string }>("/admin/accounts", "POST", { email: address, role });
          setLink(result.link);
          setAddress("");
          await rows.reload();
        }, "Invitation created.");
      }}>
        <Field label="Email"><input type="email" required value={address} onChange={(event) => setAddress(event.target.value)} /></Field>
        <Field label="Role"><select value={role} onChange={(event) => setRole(event.target.value === "teacher" ? "teacher" : "student")}><option value="student">Student</option><option value="teacher">Teacher</option></select></Field>
        <button className="primary" disabled={action.busy}>Create invitation</button>
      </form>
      {link && <div className="share-link inline-form"><Field label="One-time link" hint="Share this link with the account holder. It expires in 24 hours."><input value={link} readOnly onFocus={(event) => event.target.select()} /></Field>
        <button type="button" onClick={() => void action.execute(() => navigator.clipboard.writeText(link), "Link copied.")}>Copy link</button>
      </div>}
    </Panel>
    <Panel title="Workspace accounts"><Resource {...rows}><ul className="settings-list">
      {rows.value?.map((entry) => <li className="setting" key={entry.id}>
        <div><strong>{entry.email}</strong><small>{entry.role === "admin" ? "Administrator" : <>{entry.role === "teacher" ? "Teacher" : "Student"} · {!entry.active ? "Blocked" : entry.invited ? "Invited" : "Active"}</>}</small></div>
        <div className="actions">
          <button disabled={action.busy || !entry.active} onClick={() => void action.execute(async () => {
            const result = await api<{ link: string }>("/admin/accounts/" + entry.id + "/reset", "POST");
            setLink(result.link);
          }, "Password reset link created.")}>Reset link</button>
          {entry.role !== "admin" && <button disabled={action.busy} onClick={() => void action.execute(async () => {
            await api("/admin/accounts/" + entry.id, "PATCH", { active: !entry.active });
            await rows.reload();
          }, entry.active ? "Account blocked." : "Account enabled.")}>{entry.active ? "Block" : "Enable"}</button>}
        </div>
      </li>)}
    </ul></Resource></Panel>
  </>;
}

function modelFormData(form: HTMLFormElement) {
  const data = new FormData(form);
  return {
    label: data.get("label"), connection: data.get("connection"), name: data.get("name"), tokenField: data.get("tokenField"),
    supportsTools: data.has("supportsTools"), supportsImages: data.has("supportsImages"),
    includeUsage: data.has("includeUsage"), maxOutput: Number(data.get("maxOutput")),
  };
}

function ModelFields({ connections, model }: { connections: Connection[]; model?: ModelSpec }) {
  return <>
    <div className="fields-grid">
      <Field label="Name in workspace"><input name="label" defaultValue={model?.label} maxLength={100} required /></Field>
      <Field label="Model identifier"><input name="name" defaultValue={model?.name} maxLength={200} required /></Field>
      <Field label="Connection"><select name="connection" defaultValue={model?.connection ?? ""} required>
        <option value="">Choose a connection</option>
        {connections.map(({ id, origin }) => <option key={id} value={id}>{id} · {origin}</option>)}
      </select></Field>
      <Field label="Output limit per attempt"><input type="number" name="maxOutput" defaultValue={model?.maxOutput ?? 1024} min={1} max={4096} required /></Field>
      <Field label="Provider’s token limit field"><select name="tokenField" defaultValue={model?.tokenField ?? "max_tokens"}>
        <option value="max_tokens">max_tokens</option><option value="max_completion_tokens">max_completion_tokens</option>
      </select></Field>
    </div>
    <label className="check"><input type="checkbox" name="supportsTools" defaultChecked={model?.supportsTools} /> Supports tool calls</label>
    <label className="check"><input type="checkbox" name="supportsImages" defaultChecked={model?.supportsImages} /> Supports image inputs</label>
    <label className="check"><input type="checkbox" name="includeUsage" defaultChecked={model?.includeUsage ?? true} /> Request usage in the stream</label>
  </>;
}

function Models() {
  const rows = useResource<ModelProfile[]>("/admin/models");
  const connections = useResource<Connection[]>("/admin/connections");
  const action = useAction();
  const choices = connections.value?.filter(({ kind }) => kind === "model") ?? [];
  return <>
    <Heading title="Models" text="Register model profiles that agents can use in a route." />
    {action.feedback}
    <Panel title="Register model">
      <Resource {...connections}>{choices.length ? <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void action.execute(async () => {
          await api("/admin/models", "POST", modelFormData(form));
          form.reset();
          await rows.reload();
        }, "Model registered.");
      }}>
        <ModelFields connections={choices} />
        <div><button className="primary" disabled={action.busy}>Register model</button></div>
      </form> : <Notice>Add a model connection in the server configuration, then return here.</Notice>}</Resource>
    </Panel>
    <Panel title="Registered models"><Resource {...rows}>
      {rows.value?.length ? <ul className="settings-list">{rows.value.map((model) => <li key={model.id} className="setting">
        <div><strong>{model.label}</strong><small>{model.name} · {model.enabled ? "Enabled" : "Disabled"}{model.supportsTools ? " · Tool calling" : ""}{model.supportsImages ? " · Image inputs" : ""}</small></div>
        <button disabled={action.busy} onClick={() => void action.execute(async () => {
          await api("/admin/models/" + model.id, "PATCH", { enabled: !model.enabled }); await rows.reload();
        }, "Model status updated.")}>{model.enabled ? "Disable" : "Enable"}</button>
      </li>)}</ul> : <p>No models registered.</p>}
    </Resource></Panel>
  </>;
}

function ToolRow({ tool, save, busy }: { tool: Tool; save: (data: { policy: Policy | null; readOnly: boolean }) => void; busy: boolean }) {
  const [policy, setPolicy] = useState<Policy | "default">(tool.override ?? "default");
  const [readOnly, setReadOnly] = useState(tool.readOnly);
  return <li>
    <form className="setting tool-setting" onSubmit={(event) => {
      event.preventDefault();
      save({ policy: policy === "default" ? null : policy, readOnly });
    }}>
      <div><strong>{tool.label}</strong><small>{tool.enabled ? policyLabel[tool.policy] : "Unavailable"}</small></div>
      <label className="check"><input type="checkbox" disabled={!tool.enabled || ["builtin:read", "builtin:bash", "builtin:edit", "builtin:write"].includes(tool.key)} checked={readOnly} onChange={(event) => setReadOnly(event.target.checked)} /> Read-only</label>
      <select aria-label={"Workspace policy for " + tool.label} disabled={!tool.enabled} value={policy} onChange={(event) => setPolicy(event.target.value as Policy | "default")}>
        <option value="default">Use default</option>
        {Object.entries(policyLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <button disabled={busy || !tool.enabled || (policy === (tool.override ?? "default") && readOnly === tool.readOnly)}>Save policy</button>
    </form>
  </li>;
}

function Tools() {
  const rows = useResource<Tool[]>("/admin/tools");
  const servers = useResource<Remote[]>("/admin/mcp");
  const connections = useResource<Connection[]>("/admin/connections");
  const action = useAction();
  const choices = connections.value?.filter(({ id, kind }) => kind === "mcp" && !servers.value?.some(({ connection }) => connection === id)) ?? [];
  return <>
    <Heading title="Tools & MCP" text="Connect trusted servers and set workspace-wide tool policies." />
    {action.feedback}
    <Panel title="MCP servers">
      <Resource {...connections}>{choices.length ? <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void action.execute(async () => {
          await api("/admin/mcp", "POST", { label: data.get("label"), connection: data.get("connection") });
          form.reset(); await servers.reload();
        }, "MCP server registered. Synchronize its tools to make them available.");
      }}>
        <Field label="Server name"><input name="label" maxLength={100} required /></Field>
        <Field label="Connection"><select name="connection" required>{choices.map(({ id }) => <option key={id} value={id}>{id}</option>)}</select></Field>
        <button className="primary" disabled={action.busy}>Register server</button>
      </form> : !servers.value?.length && <Notice>Add an MCP connection in the server configuration to register it here.</Notice>}</Resource>
      <Resource {...servers}><ul className="settings-list">{servers.value?.map((server) => <li className="setting" key={server.id}>
        <div><strong>{server.label}</strong><small>{server.connection} · {server.enabled ? "Enabled" : "Disabled"}</small></div>
        <div className="actions">
          <button disabled={action.busy} onClick={() => void action.execute(async () => {
            await api("/admin/mcp/" + server.id + "/sync", "POST");
            await rows.reload();
          }, "Tool catalog synchronized.")}>Sync tools</button>
          <button disabled={action.busy} onClick={() => void action.execute(async () => {
            await api("/admin/mcp/" + server.id, "PATCH", { enabled: !server.enabled });
            await Promise.all([servers.reload(), rows.reload()]);
          }, "Server status updated.")}>{server.enabled ? "Disable" : "Enable"}</button>
        </div>
      </li>)}</ul></Resource>
    </Panel>
    <Panel title="Tool permissions"><Resource {...rows}><ul className="settings-list">
      {rows.value?.map((tool) => <ToolRow key={tool.key + ":" + tool.override + ":" + tool.readOnly} tool={tool} busy={action.busy} save={(data) => void action.execute(async () => {
        await api("/admin/tools/" + encodeURIComponent(tool.key), "PATCH", data);
        await rows.reload();
      }, "Policy saved.")} />)}
    </ul></Resource></Panel>
  </>;
}

function Skills() {
  const rows = useResource<SkillSummary[]>("/admin/skills");
  const action = useAction();
  const [markdown, setMarkdown] = useState("");
  return <>
    <Heading title="Skills" text="Import versioned instructions and reference files for your agents." />
    {action.feedback}
    <Panel title="Import Skill"><form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const entries = new FormData(form).getAll("references").filter((entry): entry is File => entry instanceof File && !!entry.name);
      void action.execute(async () => {
        if (entries.length > 12 || entries.some((file) => file.size > 24000)) throw new Error("Choose up to 12 reference files, each at most 24 KB.");
        const files = await Promise.all(entries.map(async (file) => ({ path: "references/" + file.name, text: await file.text() })));
        await api("/admin/skills", "POST", { markdown, files });
        setMarkdown(""); form.reset(); await rows.reload();
      }, "Skill revision imported.");
    }}>
      <Field label="Load SKILL.md"><input type="file" accept=".md,text/markdown,text/plain" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void action.execute(async () => {
          if (file.size > 24000) throw new Error("Choose a SKILL.md file at most 24 KB.");
          setMarkdown(await file.text());
        });
      }} /></Field>
      <Field label="SKILL.md contents" hint="Include YAML front matter with name and description, followed by instructions.">
        <textarea className="mono" rows={8} value={markdown} onChange={(event) => setMarkdown(event.target.value)} maxLength={24000} required />
      </Field>
      <Field label="References" hint="Select .md or .txt files to add under references/."><input type="file" name="references" accept=".md,.txt" multiple /></Field>
      <div><button className="primary" disabled={action.busy}>Import revision</button></div>
    </form></Panel>
    <Panel title="Imported Skills"><Resource {...rows}>
      {rows.value?.length ? <ul className="settings-list">{rows.value.map((skill) => <li className="setting" key={skill.id}>
        <div><strong>{skill.name}</strong><small>{skill.description}</small></div><span className="pill">v{skill.revision}</span>
      </li>)}</ul> : <p>No Skills imported.</p>}
    </Resource></Panel>
  </>;
}

function Audit() {
  const rows = useResource<AuditItem[]>("/admin/audit");
  return <>
    <Heading title="Audit log" text="Review recent configuration changes, tool decisions and run outcomes." />
    <Panel><Resource {...rows}>
      {rows.value?.length ? <ul className="settings-list audit-list">{rows.value.map((row) => <li key={row.id}>
        <details><summary><strong>{row.action.replaceAll(".", " · ").replaceAll("_", " ")}</strong><time dateTime={row.created_at}>{displayDate(row.created_at)}</time></summary>
          <div><p>Entity {row.entity_id}</p><p>Actor {row.actor_id ?? "System"}</p><pre>{JSON.stringify(row.data, null, 2)}</pre></div>
        </details>
      </li>)}</ul> : <p>No events recorded.</p>}
    </Resource></Panel>
  </>;
}

export function Admin({ path }: { path: string }) {
  const detail = /^\/admin\/agents\/([^/]+)$/.exec(path);
  const index = detail ? "/admin" : path;
  const pages: Record<string, ReactNode> = { "/admin": <Agents />, "/admin/models": <Models />, "/admin/tools": <Tools />, "/admin/skills": <Skills />, "/admin/accounts": <Accounts />, "/admin/courses": <Courses />, "/admin/audit": <Audit /> };
  return <div className="page admin-layout">
    <nav className="admin-nav" aria-label="Administration">{sections.map(([href, title]) => <Link key={href} href={href} aria-current={index === href ? "page" : undefined}>{title}</Link>)}</nav>
    <div className="admin-content">{detail ? <AgentEditor id={detail[1]} /> : pages[path] ?? <Empty title="Page not found" text="Choose a section in Administration." />}</div>
  </div>;
}

export function TeachingAgents({ path }: { path: string }) {
  const detail = /^\/teacher\/agents\/([^/]+)$/.exec(path);
  const agents = useResource<AgentSummary[]>("/teacher/agents");
  const models = useResource<TeachingModel[]>("/teacher/models");
  const modelAction = useAction();
  const [modelEditor, setModelEditor] = useState<TeachingModel | "new" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = detail?.[1];
  const agent = agents.value?.find(({ id }) => id === selected);
  useEffect(() => {
    const element = dialog.current;
    if (selected && element && !element.open) {
      element.showModal();
      if (selected === "new") element.querySelector("input")?.focus();
    }
  }, [selected]);
  return <div className="page catalogue">
    <section className="panel harness-section">
      <Heading title="Models" text="Register your own models and view the shared profiles available for your agents."
        actions={<button className="primary" onClick={() => setModelEditor("new")}>+ Register model</button>} />
      {modelAction.feedback}
      <h2>Registered models</h2>
      <Resource {...models}>
        {models.value?.length ? <ul className="list harness-list">{models.value.map((model) => <li key={model.id}>
          <div className="harness-row">
            {model.canManage ? <button className="harness-model-edit" onClick={() => setModelEditor(model)}><strong>{model.label}</strong><small>{model.name}{model.supportsTools ? " · Tool calling" : ""}</small></button>
              : <div><strong>{model.label}</strong><small>{model.name}{model.supportsTools ? " · Tool calling" : ""}</small></div>}
            <div className="actions">
              <span className={"pill" + (model.enabled ? " green" : "")}>{model.enabled ? "Enabled" : "Disabled"}</span>
              {model.canManage ? <button disabled={modelAction.busy} onClick={() => void modelAction.execute(async () => {
                await api("/teacher/models/" + model.id, "PATCH", { enabled: !model.enabled });
                await models.reload();
              })}>{model.enabled ? "Disable" : "Enable"}</button> : <span className="pill">Shared</span>}
            </div>
          </div>
        </li>)}</ul> : <p className="muted">No models are available.</p>}
      </Resource>
    </section>
    <section className="panel harness-section">
      <Heading title="Agent Harness" text="Create, test and publish your teaching agents."
        actions={<Link href="/teacher/agents/new" className="button primary">+ Create agent</Link>} />
      <h2>All agents</h2>
      <Resource {...agents}>
        {agents.value?.length ? <ul className="list harness-list">{agents.value.map((item) => <li key={item.id}>
          <Link href={"/teacher/agents/" + item.id}><div><strong>{item.label}</strong>
            <small>{[item.modelLabel, item.toolCount + (item.toolCount === 1 ? " tool" : " tools"),
              item.version ? "Published v" + item.version : "Draft"].filter(Boolean).join(" · ")}</small></div>
            <span className="harness-open">Open →</span></Link>
        </li>)}</ul> : <p className="muted">No agents yet.</p>}
      </Resource>
    </section>
    {modelEditor && <TeachingModelDialog
      model={modelEditor === "new" ? undefined : modelEditor}
      onClose={() => setModelEditor(null)}
      onSave={async () => {
        await models.reload();
        setModelEditor(null);
      }} />}
    {selected && <dialog className="harness-dialog" ref={dialog} aria-labelledby="harness-dialog-title" onCancel={(event) => {
      event.preventDefault();
      navigate("/teacher/agents");
    }}>
      <div className="dialog-heading">
        <h2 id="harness-dialog-title">{selected === "new" ? "Create agent" : agent?.label ?? "Edit agent"}</h2>
        <Link href="/teacher/agents" className="button harness-close" aria-label="Close">×</Link>
      </div>
      <AgentEditor key={selected} id={selected === "new" ? undefined : selected} teaching />
    </dialog>}
  </div>;
}

function TeachingModelDialog({ model, onClose, onSave }: { model?: TeachingModel; onClose: () => void; onSave: () => Promise<void> }) {
  const connections = useResource<Connection[]>("/teacher/connections");
  const action = useAction();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const path = model ? "/teacher/models/" + model.id : "/teacher/models";
  return <dialog className="harness-dialog harness-model-dialog" ref={dialog} aria-labelledby="harness-model-title" onCancel={(event) => {
    event.preventDefault();
    if (!action.busy) onClose();
  }}>
    <div className="dialog-heading">
      <h2 id="harness-model-title">{model?.label ?? "Register model"}</h2>
      <button className="harness-close" type="button" disabled={action.busy} onClick={onClose} aria-label="Close">×</button>
    </div>
    {action.feedback}
    <Resource {...connections}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const spec = modelFormData(event.currentTarget);
        void action.execute(async () => {
          await api(path, model ? "PATCH" : "POST", model ? { spec } : spec);
          await onSave();
        });
      }}>
        <ModelFields connections={connections.value ?? []} model={model} />
        <div className="harness-modal-actions">
          {model && <button type="button" className="harness-delete" disabled={action.busy} aria-expanded={confirmDelete}
            onClick={() => setConfirmDelete(!confirmDelete)}>Delete model</button>}
          <button type="button" disabled={action.busy} onClick={onClose}>Cancel</button>
          <button className="primary" disabled={action.busy || !connections.value?.length}>{model ? "Save model" : "Register model"}</button>
        </div>
      </form>
      {confirmDelete && <div className="notice warning">
        <p>Delete this model profile?</p>
        <div className="actions">
          <button onClick={() => setConfirmDelete(false)} disabled={action.busy}>Keep model</button>
          <button className="danger" disabled={action.busy} onClick={() => void action.execute(async () => {
            await api(path, "DELETE");
            await onSave();
          })}>Confirm deletion</button>
        </div>
      </div>}
    </Resource>
  </dialog>;
}

function Courses() {
  const courses = useResource<CourseAdmin[]>("/admin/courses");
  const accounts = useResource<Account[]>("/admin/accounts");
  const agents = useResource<AgentSummary[]>("/admin/agents");
  const moodle = useResource<MoodleData>("/admin/moodle");
  const action = useAction();
  const [draft, setDraft] = useState<CourseAdmin>({ id: "", title: "", description: "", moodleId: null, teacherIds: [], studentIds: [], agentIds: [] });
  const selectCourse = (id: string) => setDraft(courses.value?.find((course) => course.id === id) ?? { id: "", title: "", description: "", moodleId: null, teacherIds: [], studentIds: [], agentIds: [] });
  const choices = [
    { key: "teacherIds", title: "Teachers", options: accounts.value?.filter(({ role }) => role === "teacher").map(({ id, email }) => ({ id, name: email })) },
    { key: "studentIds", title: "Students", options: accounts.value?.filter(({ role }) => role === "student" || role === "user").map(({ id, email }) => ({ id, name: email })) },
    { key: "agentIds", title: "Agents", options: agents.value?.map(({ id, label, version }) => ({ id, name: label + (version ? "" : " (draft)") })) },
  ] as const;
  return <>
    <Heading title="Subjects" text="Manage subject membership and which assistants are available to the class." />
    {action.feedback}
    <Resource value={courses.value && accounts.value && agents.value && moodle.value} error={courses.error || accounts.error || agents.error || moodle.error}>
      <Panel>
        <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          void action.execute(async () => {
            const saved = await api<{ id: string }>("/admin/courses" + (draft.id ? "/" + draft.id : ""), draft.id ? "PUT" : "POST", draft);
            await courses.reload();
            setDraft({ ...draft, id: saved.id });
          }, "Subject saved.");
        }}>
          <Field label="Subject"><select value={draft.id} onChange={(event) => selectCourse(event.target.value)} disabled={action.busy}>
            <option value="">Create a subject</option>
            {courses.value?.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select></Field>
          <Field label="Name"><input required maxLength={100} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></Field>
          <Field label="Description"><textarea rows={3} maxLength={280} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></Field>
          <Field label="Moodle sample course"><select value={draft.moodleId ?? ""} onChange={(event) => setDraft({ ...draft, moodleId: event.target.value || null })}>
            <option value="">No linked sample course</option>
            {moodle.value?.courses.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select></Field>
          {choices.map(({ title, key, options }) => <fieldset key={key}>
            <legend>{title}</legend>
            <div className="fields-grid">{options?.map(({ id, name }) => <label className="check" key={id}>
              <input type="checkbox" checked={draft[key].includes(id)} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked ? [...draft[key], id] : draft[key].filter((value) => value !== id) })} />{name}
            </label>)}</div>
            {!options?.length && <p>No {title.toLowerCase()} available.</p>}
          </fieldset>)}
          <div><button className="primary" disabled={action.busy}>Save subject</button></div>
        </form>
      </Panel>
    </Resource>
    <CourseAnalysisModel />
  </>;
}

function CourseAnalysisModel() {
  const settings = useResource<{ modelId: string | null }>("/admin/course-analysis");
  const models = useResource<ModelProfile[]>("/admin/models");
  const [selection, setSelection] = useState<string | null>(null);
  const action = useAction();
  return <Panel title="Chat analysis model">
    {action.feedback}
    <Resource value={settings.value && models.value} error={settings.error || models.error}>
      <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        void action.execute(async () => {
          await api("/admin/course-analysis", "PUT", { modelId: (selection ?? settings.value?.modelId) || null });
          await settings.reload();
          setSelection(null);
        }, "Analysis model saved.");
      }}>
        <Field label="Model profile" hint="Used when a teacher refreshes questions and difficulties for a subject.">
          <select value={selection ?? settings.value?.modelId ?? ""} onChange={(event) => setSelection(event.target.value)}>
            <option value="">Disabled</option>
            {models.value?.map(({ id, label, enabled }) => <option key={id} value={id} disabled={!enabled}>{label}{enabled ? "" : " (disabled)"}</option>)}
          </select>
        </Field>
        <button disabled={action.busy || selection === null}>Save model</button>
      </form>
    </Resource>
  </Panel>;
}
