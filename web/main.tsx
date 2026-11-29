import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Account, CatalogAgent, CourseSummary } from "../shared/contracts.js";
import { Admin, TeachingAgents } from "./admin";
import { Chat, type ConversationSummary } from "./chat";
import { api, displayDate, errorText } from "./api";
import { Calendar, Statistics } from "./learning";
import { TeacherInsights } from "./insights";
import { Empty, Field, Heading, Link, Notice, navigate } from "./ui";
import "@fontsource-variable/inter";
import "./styles.css";

function Identity() {
  return <Link href="/" className="brand"><span aria-hidden="true" className="brand-mark">UH</span><span>UniHarness</span></Link>;
}

const loginRoles = [
  { role: "student", name: "Student", initials: "ST", description: "Open your courses and ask your AI assistant for help." },
  { role: "teacher", name: "Teacher", initials: "TE", description: "Open your teaching workspace and see the courses assigned to you." },
] as const;

const roleNames = { student: "Student", teacher: "Teacher", admin: "Administrator" } as const;
type LoginRole = keyof typeof roleNames;

function AuthPage({ activate, onLogin }: { activate: boolean; onLogin: (user: Account) => void }) {
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [role, setRole] = useState<LoginRole | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [secret] = useState(() => new URLSearchParams(location.hash.slice(1)).get("token"));
  useEffect(() => {
    if (activate && location.hash) history.replaceState(null, "", location.pathname);
  }, [activate]);
  useEffect(() => {
    const modal = dialog.current;
    if (role && modal && !modal.open) {
      modal.showModal();
      modal.querySelector<HTMLInputElement>('input[name="email"]')?.focus();
    }
  }, [role]);

  function selectRole(next: LoginRole) {
    setError("");
    setRole(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      if (activate) {
        await api("/activate", "POST", { token: secret, password: values.get("password") });
        setMessage("Password saved. Sign in to open your workspace.");
        navigate("/");
      } else {
        const user = await api<Account>("/session", "POST", { email: values.get("email"), password: values.get("password"), role });
        onLogin(user);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setPending(false);
    }
  }
  const form = <form onSubmit={submit} className="stack" key={activate ? "activation" : role}>
    {!activate && <Field label="Email"><input type="email" name="email" autoComplete="username" required /></Field>}
    <Field label="Password" hint={activate ? "Use at least 12 characters." : undefined}>
      <input type="password" name="password" autoComplete={activate ? "new-password" : "current-password"} minLength={activate ? 12 : undefined} maxLength={128} required />
    </Field>
    <button className="primary full" disabled={pending || (activate && !secret)}>{pending ? "Please wait…" : activate ? "Save password" : "Log in"}</button>
  </form>;

  return <>
    <header className="auth-header">
      <Identity />
      {!activate && <button className="admin-login" onClick={() => selectRole("admin")}>Administrator login</button>}
    </header>
    {activate ? <main className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-title">
        <h1 id="auth-title">Set your password</h1>
        <p>Choose a password for your workspace account.</p>
        {error && <Notice kind="error">{error}</Notice>}
        {!secret && <Notice kind="error">Open the activation link provided by your administrator.</Notice>}
        {form}
        <Link href="/">Back to sign in</Link>
      </section>
    </main> : <main className="role-selection">
      <h1>Choose Your Role to Log In</h1>
      {message && <Notice kind="success">{message}</Notice>}
      <div className="role-cards">{loginRoles.map(({ role, name, initials, description }) => <section className={"auth-card role-card " + role} key={role}>
        <span className="role-mark" aria-hidden="true">{initials}</span>
        <h2>{name} Dashboard</h2>
        <p>{description}</p>
        <button className={(role === "student" ? "primary" : "secondary") + " full"} onClick={() => selectRole(role)}>Log in as {name} →</button>
      </section>)}</div>
    </main>}
    {!activate && <dialog className="auth-card login-dialog" ref={dialog} aria-labelledby="login-title" onClose={() => setRole(null)} onCancel={(event) => { if (pending) event.preventDefault(); }}>
      <div className="dialog-heading">
        <h2 id="login-title">{role ? `Log in as ${roleNames[role]}` : "Log in"}</h2>
        <button type="button" className="ghost" aria-label="Close" disabled={pending} onClick={() => dialog.current?.close()}>×</button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {form}
    </dialog>}
  </>;
}

function Catalogue({ chatIndex, role }: { chatIndex: boolean; role: LoginRole }) {
  const [agents, setAgents] = useState<CatalogAgent[] | null>(null);
  const [courses, setCourses] = useState<CourseSummary[] | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState("");
  useEffect(() => {
    let stale = false;
    Promise.all([api<CatalogAgent[]>("/catalog"), api<ConversationSummary[]>("/conversations"), api<CourseSummary[]>("/courses")])
      .then(([list, chats, subjects]) => { if (!stale) { setAgents(list); setConversations(chats); setCourses(subjects); } })
      .catch((failure) => { if (!stale) setError(errorText(failure)); });
    return () => { stale = true; };
  }, []);
  async function open(agentId: string, courseId?: string) {
    setCreating((courseId ?? "") + agentId);
    setError("");
    try {
      const conversation = await api<ConversationSummary>("/conversations", "POST", { agentId, courseId });
      navigate("/chat/" + conversation.id);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setCreating("");
    }
  }
  const recent = conversations.length > 0 && <section className="panel recent">
    <h2>{chatIndex ? "Your conversations" : "Recent conversations"}</h2>
    <ul className="list">{conversations.map((entry) =>
      <li key={entry.id}><Link href={"/chat/" + entry.id}><strong>{entry.label}</strong><time dateTime={entry.updated_at}>{displayDate(entry.updated_at)}</time></Link></li>)}</ul>
  </section>;
  return <div className="page catalogue">
    <section className="panel catalogue-intro">
      <Heading title={chatIndex ? "Harness Chat" : role === "teacher" ? "Your teaching workspace" : "Your AI workspace"} text={chatIndex ? "Open a previous conversation or choose an agent to start a new one." : role === "teacher" ? "Open a subject or manage your teaching agents." : "Choose a subject or an agent to start a conversation."} />
      {!chatIndex && <div className="actions">
        {role === "teacher" && <><Link className="button primary" href="/teacher/questions">Review student questions →</Link>
          <Link className="button secondary" href="/teacher/agents">Open Agent Harness →</Link></>}
        {conversations.length > 0 && <Link className="button secondary" href={"/chat/" + conversations[0].id}>Continue last conversation →</Link>}
      </div>}
    </section>
    {error && <Notice kind="error">{error}</Notice>}
    {!agents && !error && <Notice>Loading agents…</Notice>}
    {chatIndex && recent}
    {courses && role !== "admin" && <section className="panel">
      <h2>Your subjects</h2>
      {courses.length === 0 ? <Empty title="No subjects assigned" text="Subjects will appear here when an administrator adds you." /> :
        <div className="cards">{courses.map((course) => <article className="agent-card" key={course.id}>
          <h3>{course.title}</h3>
          {course.description && <p>{course.description}</p>}
          {role === "teacher" ? <small>{course.studentCount} {course.studentCount === 1 ? "student" : "students"}</small> : course.teachers.length > 0 && <small>{course.teachers.join(", ")}</small>}
          {course.agents.length === 0 && <small>No published agents</small>}
          {course.agents.map((agent) => <button key={agent.id} onClick={() => void open(agent.id, course.id)} disabled={!!creating}>
            {creating === course.id + agent.id ? "Opening…" : agent.label + " →"}
          </button>)}
        </article>)}</div>}
    </section>}
    {agents && <section className="panel">
      <h2>Available agents</h2>
      {agents.length === 0 ? <Empty title="No agents available" text="Published agents will appear here when your administrator gives you access." /> :
        <div className="cards">{agents.map((agent) =>
          <article className="agent-card" key={agent.id}>
            <span className="agent-mark" aria-hidden="true">{agent.label.slice(0, 1).toUpperCase()}</span>
            <div><h3>{agent.label}</h3>{agent.description && <p>{agent.description}</p>}</div>
            <button onClick={() => void open(agent.id)} disabled={!!creating} aria-label={"Start chat with " + agent.label}>{creating === agent.id ? "Opening…" : "Start chat →"}</button>
          </article>)}</div>}
    </section>}
    {!chatIndex && recent}
  </div>;
}

function App() {
  const [user, setUser] = useState<Account | null | undefined>(undefined);
  const [path, setPath] = useState(location.pathname);
  const [error, setError] = useState("");
  useEffect(() => {
    const change = () => { setPath(location.pathname); window.scrollTo(0, 0); };
    window.addEventListener("popstate", change);
    void api<{ user: Account | null }>("/session").then((session) => setUser(session.user)).catch((failure) => { setUser(null); setError(errorText(failure)); });
    return () => window.removeEventListener("popstate", change);
  }, []);
  async function logout() {
    try {
      await api("/session", "DELETE");
      setUser(null);
      navigate("/");
    } catch (failure) {
      setError(errorText(failure));
    }
  }
  if (user === undefined) return <><header className="auth-header"><Identity /></header><main className="auth-shell"><Notice>Loading workspace…</Notice></main></>;
  if (!user || path === "/activate") return <><AuthPage activate={path === "/activate"} onLogin={setUser} />{error && <Notice kind="error">{error}</Notice>}</>;
  const isAdmin = path.startsWith("/admin") && user.role === "admin";
  const chat = /^\/chat\/([^/]+)$/.exec(path);
  const chatIndex = path === "/chat";
  const role = user.role === "user" ? "student" : user.role;
  const calendar = path === "/calendar";
  const statistics = path === "/statistics" && role === "student";
  const teachingAgents = role === "teacher" && (path === "/teacher/agents" || path.startsWith("/teacher/agents/"));
  const questions = role === "teacher" && path === "/teacher/questions";
  return <>
    <a className="skip" href="#main">Skip to content</a>
    <header className="topbar"><div className="topbar-inner">
      <div className="account-identity">
        <div><Identity /><span className="pill">{roleNames[role]}</span></div>
        <span className="account-email" title={user.email}>{user.email}</span>
      </div>
      <nav aria-label="Workspace">
        <Link href="/" aria-current={!isAdmin && !chat && !chatIndex && !calendar && !statistics && !teachingAgents && !questions ? "page" : undefined}>Home</Link>
        <Link href="/chat" aria-current={chat || chatIndex ? "page" : undefined}>Harness Chat</Link>
        {role !== "admin" && <Link href="/calendar" aria-current={calendar ? "page" : undefined}>Calendar</Link>}
        {role === "student" && <Link href="/statistics" aria-current={statistics ? "page" : undefined}>Statistics</Link>}
        {role === "teacher" && <Link href="/teacher/agents" aria-current={teachingAgents ? "page" : undefined}>Agent Harness</Link>}
        {role === "teacher" && <Link href="/teacher/questions" aria-current={questions ? "page" : undefined}>Questions</Link>}
        {user.role === "admin" && <Link href="/admin" aria-current={isAdmin ? "page" : undefined}>Administration</Link>}
      </nav>
      <button className="sign-out" onClick={() => void logout()}>Log out</button>
    </div></header>
    <main id="main">
      {error && <Notice kind="error">{error}</Notice>}
      {isAdmin ? <Admin path={path} key={path} /> : teachingAgents ? <TeachingAgents path={path} key={path} /> : questions ? <TeacherInsights />
        : chat ? <Chat id={chat[1]} teaching={role === "teacher"} key={chat[1]} />
        : calendar ? <Calendar teaching={role === "teacher"} /> : statistics ? <Statistics /> : <Catalogue chatIndex={chatIndex} role={role} />}
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
