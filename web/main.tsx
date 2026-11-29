import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Account, CatalogAgent } from "../shared/contracts.js";
import { Admin } from "./admin";
import { Chat, type ConversationSummary } from "./chat";
import { api, displayDate, errorText } from "./api";
import { Empty, Field, Heading, Link, Notice, navigate } from "./ui";
import "./styles.css";

function Identity() {
  return <Link href="/" className="brand"><span aria-hidden="true" className="brand-mark"><i /><i /><i /></span><span>Agent Workspace</span></Link>;
}

function AuthPage({ activate, onLogin }: { activate: boolean; onLogin: (user: Account) => void }) {
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [secret] = useState(() => new URLSearchParams(location.hash.slice(1)).get("token"));
  useEffect(() => {
    if (activate && location.hash) history.replaceState(null, "", location.pathname);
  }, [activate]);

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
        const user = await api<Account>("/session", "POST", { email: values.get("email"), password: values.get("password") });
        onLogin(user);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setPending(false);
    }
  }
  return <main className="auth-shell">
    <Identity />
    <section className="auth-card">
      <h1>{activate ? "Set your password" : "Sign in"}</h1>
      <p>{activate ? "Choose a password for your workspace account." : "Use your university workspace account."}</p>
      {message && !activate && <Notice kind="success">{message}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {activate && !secret && <Notice kind="error">Open the activation link provided by your administrator.</Notice>}
      <form onSubmit={submit} className="stack">
        {!activate && <Field label="Email"><input type="email" name="email" autoComplete="username" required /></Field>}
        <Field label="Password" hint={activate ? "Use at least 12 characters." : undefined}>
          <input type="password" name="password" autoComplete={activate ? "new-password" : "current-password"} minLength={activate ? 12 : undefined} maxLength={128} required />
        </Field>
        <button className="primary full" disabled={pending || (activate && !secret)}>{pending ? "Please wait…" : activate ? "Save password" : "Sign in"}</button>
      </form>
      {activate && <Link href="/">Back to sign in</Link>}
    </section>
  </main>;
}

function Catalogue() {
  const [agents, setAgents] = useState<CatalogAgent[] | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState("");
  useEffect(() => {
    let stale = false;
    Promise.all([api<CatalogAgent[]>("/catalog"), api<ConversationSummary[]>("/conversations")])
      .then(([list, chats]) => { if (!stale) { setAgents(list); setConversations(chats); } })
      .catch((failure) => { if (!stale) setError(errorText(failure)); });
    return () => { stale = true; };
  }, []);
  async function open(agentId: string) {
    setCreating(agentId);
    setError("");
    try {
      const conversation = await api<ConversationSummary>("/conversations", "POST", { agentId });
      navigate("/chat/" + conversation.id);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setCreating("");
    }
  }
  return <div className="page catalogue">
    <Heading title="Agent catalog" text="Choose an agent to start a conversation." />
    {error && <Notice kind="error">{error}</Notice>}
    {!agents && !error && <Notice>Loading agents…</Notice>}
    {agents?.length === 0 && <Empty title="No agents available" text="Published agents will appear here when your administrator gives you access." />}
    {!!agents?.length && <div className="cards">{agents.map((agent) =>
      <article className="agent-card" key={agent.id}>
        <span className="agent-mark" aria-hidden="true">{agent.label.slice(0, 1).toUpperCase()}</span>
        <div><h2>{agent.label}</h2>{agent.description && <p>{agent.description}</p>}</div>
        <button className="primary" onClick={() => void open(agent.id)} disabled={!!creating} aria-label={"Start chat with " + agent.label}>{creating === agent.id ? "Opening…" : "Start chat"}</button>
      </article>)}</div>}
    {!!conversations.length && <section className="recent">
      <h2>Recent conversations</h2>
      <ul className="list">{conversations.map((entry) =>
        <li key={entry.id}><Link href={"/chat/" + entry.id}><strong>{entry.label}</strong><span>{displayDate(entry.updated_at)}</span></Link></li>)}</ul>
    </section>}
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
  if (user === undefined) return <main className="auth-shell"><Identity /><Notice>Loading workspace…</Notice></main>;
  if (!user || path === "/activate") return <><AuthPage activate={path === "/activate"} onLogin={setUser} />{error && <Notice kind="error">{error}</Notice>}</>;
  const isAdmin = path.startsWith("/admin") && user.role === "admin";
  const chat = /^\/chat\/([^/]+)$/.exec(path);
  return <>
    <a className="skip" href="#main">Skip to content</a>
    <header className="topbar"><div className="topbar-inner">
      <Identity />
      <nav aria-label="Workspace">
        <Link href="/" aria-current={!isAdmin ? "page" : undefined}>Catalog</Link>
        {user.role === "admin" && <Link href="/admin" aria-current={isAdmin ? "page" : undefined}>Administration</Link>}
      </nav>
      <div className="account"><span title={user.email}>{user.email}</span><button className="ghost" onClick={() => void logout()}>Sign out</button></div>
    </div></header>
    <main id="main">
      {error && <Notice kind="error">{error}</Notice>}
      {isAdmin ? <Admin path={path} key={path} /> : chat ? <Chat id={chat[1]} key={chat[1]} /> : <Catalogue />}
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
