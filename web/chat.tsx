import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PendingApproval, RunEvent, RunStatus } from "../shared/contracts.js";
import { terminalStatus } from "../shared/run-status.js";
import { api, displayDate, errorText } from "./api";
import { Empty, Link, Notice, navigate } from "./ui";
import { WorkspacePanel } from "./workspace";

export type ConversationSummary = { id: string; agent_id: string; course_id: string | null; label: string; preview: boolean; updated_at: string };
type Run = { id: string; status: RunStatus; reason: string | null; pending: PendingApproval | null };
type Conversation = ConversationSummary & { courseTitle: string | null; messages: { id: string; role: "user" | "assistant"; content: string }[]; latestRun: Run | null; canRun: boolean; workspaceEnabled: boolean };
const explanations: Record<string, string> = {
  time_budget_reached: "The run reached its active time limit.",
  token_budget_reached: "The run reached its generation limit.",
  tool_call_budget_reached: "The run reached its tool call limit.",
  model_call_budget_reached: "The run reached its model attempt limit.",
  context_budget_reached: "The input exceeds this agent’s context limit.",
  no_compatible_model: "No compatible model is available.",
  access_revoked: "Your access to this agent changed.",
  answer_truncated: "The answer reached the model’s generation limit.",
  action_outcome_unknown: "The external action may have completed. Check the external system before trying again.",
  server_restarted: "The run was interrupted when the service restarted.",
  user_cancelled: "Run stopped.",
  model_stream_interrupted: "The model connection was interrupted.",
};

function RunNotice({ run }: { run: Run | null }) {
  if (!run || !terminalStatus.includes(run.status) || (run.status === "completed" && !run.reason)) return null;
  const reason = run.reason ?? "";
  return <Notice kind={run.status === "failed" || run.status === "interrupted" ? "error" : "info"}>
    {explanations[reason] ?? (reason.startsWith("model_") ? "The model could not complete the request." : "The run ended before an answer was available.")}
  </Notice>;
}

export function Chat({ id, teaching }: { id: string; teaching: boolean }) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  const [input, setInput] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [partial, setPartial] = useState("");
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const stream = useRef<EventSource | null>(null);
  const lastRequest = useRef<{ text: string; id: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const live = Boolean(run && !terminalStatus.includes(run.status));
  const base = "/conversations/" + id;

  async function reload() {
    const result = await api<Conversation>(base);
    if (mounted.current) setConversation(result);
    return result;
  }

  function observe(runId: string, current?: Run) {
    stream.current?.close();
    setRun(current ?? { id: runId, status: "queued", reason: null, pending: null });
    setPending(current?.pending ?? null);
    setPartial("");
    setStatus("Starting…");
    const events = new EventSource("/api/runs/" + runId + "/events");
    stream.current = events;
    events.onopen = () => setStatus((previous) => previous === "Reconnecting…" ? "Working…" : previous);
    events.onmessage = (message) => {
      const event = JSON.parse(message.data) as RunEvent;
      if (terminalStatus.includes(event.type)) {
        events.close();
        setPending(null);
        setStatus("");
        void reload().then((latest) => {
          if (!mounted.current || stream.current !== events) return;
          setPartial("");
          setRun(latest.latestRun);
        }).catch((failure) => {
          if (!mounted.current || stream.current !== events) return;
          setRun({ id: runId, status: event.type as RunStatus, pending: null, reason: (event.data.reason as string) ?? null });
          setError(errorText(failure));
        });
        return;
      }
      switch (event.type) {
        case "queued": setStatus("Queued…"); break;
        case "running": setStatus("Working…"); break;
        case "model": setStatus("Using " + event.data.label + "…"); break;
        case "tool": setStatus("Running " + event.data.label + "…"); break;
        case "delta": setPartial((text) => text + event.data.text); break;
        case "clear": setPartial(""); break;
        case "approval":
          setPending(event.data as unknown as PendingApproval);
          setStatus("Waiting for your decision");
          break;
        case "approval_resolved": setPending(null); setStatus("Resuming…"); break;
      }
    };
    events.addEventListener("end", () => {
      events.close();
      if (stream.current === events) void reload().then((latest) => {
        if (!mounted.current || stream.current !== events) return;
        setRun(latest.latestRun);
        setPending(null);
        setPartial("");
        setStatus("");
      }).catch((failure) => { if (mounted.current) setError(errorText(failure)); });
    });
    events.onerror = () => {
      if (events.readyState === EventSource.CLOSED) return;
      setStatus("Reconnecting…");
      void api<{ user: unknown }>("/session").then(({ user }) => {
        if (!user && stream.current === events) {
          events.close();
          window.location.assign("/");
        }
      }).catch(() => {});
    };
  }

  useEffect(() => {
    mounted.current = true;
    void reload().then(async (result) => {
      if (!mounted.current) return;
      if (result.latestRun && !terminalStatus.includes(result.latestRun.status)) observe(result.latestRun.id, result.latestRun);
      else setRun(result.latestRun);
      const list = await api<ConversationSummary[]>("/conversations" + (result.preview ? "?preview=true" : ""));
      if (mounted.current) setHistory(list);
    }).catch((failure) => { if (mounted.current) setError(errorText(failure)); });
    return () => { mounted.current = false; stream.current?.close(); };
  }, [id]);

  useEffect(() => {
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 420) end.current?.scrollIntoView({ block: "nearest" });
  }, [partial, conversation?.messages.length, pending]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (busy || live || !text) return;
    setBusy(true);
    setError("");
    if (lastRequest.current?.text !== text) lastRequest.current = { text, id: crypto.randomUUID() };
    try {
      const { runId } = await api<{ runId: string }>(base + "/runs", "POST", { text, requestId: lastRequest.current.id });
      if (!mounted.current) return;
      setInput("");
      lastRequest.current = null;
      observe(runId);
      await reload();
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function control(action: "accept" | "decline" | "cancel" | "delete") {
    setBusy(true);
    setError("");
    try {
      if (action === "delete") {
        await api(base, "DELETE");
        navigate(conversation?.preview ? teaching ? "/teacher/agents" : "/admin" : "/");
      } else if (run && action === "cancel") {
        await api("/runs/" + run.id + "/cancel", "POST");
      } else if (run && pending) {
        await api("/runs/" + run.id + "/decision", "POST", { approvalId: pending.id, accept: action === "accept" });
        setPending(null);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function newChat() {
    if (!conversation?.canRun || creating) return;
    setCreating(true);
    setError("");
    try {
      const next = await api<ConversationSummary>("/conversations", "POST", { agentId: conversation.agent_id, courseId: conversation.course_id, preview: conversation.preview });
      if (mounted.current) navigate("/chat/" + next.id);
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      if (mounted.current) setCreating(false);
    }
  }

  return <div className="chat-layout page">
    <aside className="chat-sidebar">
      <div className="chat-sidebar-context">
        <Link className="back" href={conversation?.preview ? (teaching ? "/teacher/agents/" : "/admin/agents/") + conversation.agent_id : "/chat"}>← {conversation?.preview ? "Agent settings" : "All conversations"}</Link>
        {conversation && <p>{conversation.courseTitle ?? conversation.label}</p>}
      </div>
      {conversation?.canRun && <button className="secondary full" disabled={creating} onClick={() => void newChat()}>{creating ? "Opening…" : "+ New chat"}</button>}
      <h2>{conversation?.preview ? "Test conversations" : conversation?.course_id ? "Subject chats" : "Conversations"}</h2>
      <ul className="list compact">{history.filter((entry) => !conversation?.course_id || entry.course_id === conversation.course_id).map((entry) => <li key={entry.id}><Link aria-current={entry.id === id ? "page" : undefined} href={"/chat/" + entry.id}><strong>{entry.label}</strong><time dateTime={entry.updated_at}>{displayDate(entry.updated_at)}</time></Link></li>)}</ul>
    </aside>
    <section className="chat-main" aria-label="Chat">
      <div className="chat-heading">
        <div className="chat-title"><h1>{conversation?.label ?? "Conversation"}</h1>{conversation?.preview && <span className="pill amber">Draft preview</span>}</div>
        {conversation && <button disabled={busy || creating} aria-expanded={confirmDelete} onClick={() => setConfirmDelete(!confirmDelete)}>Delete chat</button>}
      </div>
      {confirmDelete && <div className="notice warning">
        <strong>Delete this conversation and its messages?</strong>
        <div className="actions"><button onClick={() => setConfirmDelete(false)}>Keep chat</button><button className="danger" disabled={busy} onClick={() => void control("delete")}>Delete conversation</button></div>
      </div>}
      {error && <Notice kind="error">{error}</Notice>}
      {conversation?.workspaceEnabled && <WorkspacePanel conversationId={id} live={live} revision={conversation} />}
      <div className="messages" aria-label="Messages">
        {conversation && !conversation.messages.length && !partial && <Empty title="Start the conversation" text="Send a message to this agent." />}
        {conversation?.messages.map((message) => <article className={"message " + message.role} key={message.id}>
          <strong>{message.role === "user" ? "You" : conversation.label}</strong>
          <div className="message-body">{message.content}</div>
        </article>)}
        {live && partial && <article className="message assistant"><strong>{conversation?.label ?? "Agent"}</strong><div className="message-body">{partial}</div></article>}
        {status && live && <p className="run-status" role="status"><i aria-hidden="true" />{status}</p>}
        {pending && live && <section className="approval">
          <h2>Approve an external action</h2>
          <p>{pending.tool}</p>
          <pre>{JSON.stringify(pending.args, null, 2)}</pre>
          <small>Expires {displayDate(pending.expiresAt)}</small>
          <div className="actions"><button disabled={busy} onClick={() => void control("decline")}>Decline</button><button className="primary" disabled={busy} onClick={() => void control("accept")}>Approve once</button></div>
        </section>}
        <RunNotice run={run} />
        <div ref={end} />
      </div>
      {conversation && <form className="composer" onSubmit={submit}>
        {!conversation.canRun && <Notice>This agent is no longer available to your account.</Notice>}
        <div className="composer-input">
          <textarea aria-label="Message" aria-describedby="composer-shortcut" rows={1} value={input} onChange={(event) => setInput(event.target.value)} maxLength={12000} placeholder="Write a message…" disabled={!conversation.canRun} onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) event.currentTarget.form?.requestSubmit();
          }} />
          {live ? <button type="button" disabled={busy} onClick={() => void control("cancel")}>Stop run</button>
            : <button type="submit" className="primary" aria-label="Send message" disabled={busy || !input.trim() || !conversation.canRun}>Send <span aria-hidden="true">↑</span></button>}
        </div>
        <small id="composer-shortcut">Ctrl / ⌘ + Enter to send</small>
      </form>}
    </section>
  </div>;
}
