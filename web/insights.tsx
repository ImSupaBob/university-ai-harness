import { useEffect, useState } from "react";
import type { CourseInsights, CourseSummary } from "../shared/contracts.js";
import { api, errorText } from "./api";
import type { ConversationSummary } from "./chat";
import { Empty, Field, Heading, Link, Notice, Panel, navigate } from "./ui";

type RecommendationAgent = { id: string; label: string; preview: boolean };

export function TeacherInsights() {
  const [courses, setCourses] = useState<CourseSummary[] | null>(null);
  const [agents, setAgents] = useState<RecommendationAgent[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([api<CourseSummary[]>("/courses"), api<RecommendationAgent[]>("/teacher/recommendation-agents")])
      .then(([list, eligible]) => {
        if (!active) return;
        setCourses(list);
        setAgents(eligible);
        setSelected(list[0]?.id ?? "");
      }).catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, []);

  return <div className="page catalogue">
    <Heading title="Frequent Questions & Difficult Topics" />
    {error && <Notice kind="error">{error}</Notice>}
    {!courses && !error && <Notice>Loading subjects…</Notice>}
    {courses?.length === 0 && <Empty title="No subjects assigned" text="Questions will be available for your assigned subjects." />}
    {!!courses?.length && <Panel>
      <Field label="Subject"><select value={selected} onChange={(event) => setSelected(event.target.value)}>
        {courses.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select></Field>
    </Panel>}
    {selected && <CourseReport key={selected} courseId={selected} />}
    {courses && <Recommendations agents={agents} />}
  </div>;
}

function CourseReport({ courseId }: { courseId: string }) {
  const endpoint = "/teacher/subjects/" + courseId + "/insights";
  const [report, setReport] = useState<CourseInsights | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void api<CourseInsights>(endpoint).then((result) => { if (active) setReport(result); })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [endpoint]);

  async function refresh() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ updated: number; failed: number; reachedBatchLimit: boolean; report: CourseInsights }>(endpoint, "POST");
      setReport(result.report);
      const updated = result.updated ? "Chats analyzed in this batch: " + result.updated + "." : "No chats updated.";
      const failures = result.failed ? " Chats the model could not analyze: " + result.failed + "." : "";
      setMessage(updated + failures + (result.reachedBatchLimit ? " Refresh again to check for more chats." : ""));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="insights-controls">
      <p className="muted">{report ? "Chats analyzed: " + report.analyzedChats : "Fetching analysis…"}</p>
      <button className="primary" disabled={busy || !report} onClick={() => void refresh()}>{busy ? "Analyzing chats…" : "Refresh analysis"}</button>
    </div>
    {error && <Notice kind="error">{error}</Notice>}
    {message && <Notice>{message}</Notice>}
    <div className="stats-details">
      <Panel title="Student questions and problems">
        {!report?.questions.length && <p>No questions or problems have been identified.</p>}
        <ul className="settings-list">{report?.questions.map(({ topic, question, problem, conversations }) =>
          <li className="insight-item" key={JSON.stringify([topic, question, problem])}>
            <div className="insights-controls"><span className="pill">{topic}</span><small>{conversations} {conversations === 1 ? "chat" : "chats"}</small></div>
            {question && <h3>{question}</h3>}
            {problem && <p className="muted">{problem}</p>}
          </li>)}</ul>
      </Panel>
      <Panel title="Difficult topics">
        {!report?.topics.length && <p>No topics yet.</p>}
        <ol className="settings-list">{report?.topics.map(({ topic, conversations }) => <li className="setting" key={topic}>
          <strong>{topic}</strong><small>{conversations} {conversations === 1 ? "chat" : "chats"}</small>
        </li>)}</ol>
      </Panel>
    </div>
  </>;
}

function Recommendations({ agents }: { agents: RecommendationAgent[] }) {
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keyFor = (agent: RecommendationAgent) => agent.id + (agent.preview ? "-draft" : "");
  const choice = agents.find((agent) => keyFor(agent) === selected) ?? agents[0];
  async function open() {
    if (!choice || busy) return;
    setBusy(true);
    setError("");
    try {
      const conversation = await api<ConversationSummary>("/conversations", "POST", { agentId: choice.id, preview: choice.preview });
      navigate("/chat/" + conversation.id);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <Panel title="Lecture recommendations">
    {error && <Notice kind="error">{error}</Notice>}
    {choice ? <div className="inline-form">
      <Field label="Recommendation agent"><select value={keyFor(choice)} onChange={(event) => setSelected(event.target.value)}>
        {agents.map((agent) => <option key={keyFor(agent)} value={keyFor(agent)}>{agent.label}{agent.preview ? " (test draft)" : ""}</option>)}
      </select></Field>
      <button className="secondary" disabled={busy} onClick={() => void open()}>{busy ? "Opening…" : "Open agent chat →"}</button>
    </div> : <p>Attach the <strong>Course questions and difficulties</strong> tool to one of <Link href="/teacher/agents">your agents</Link> to ask it for recommendations.</p>}
  </Panel>;
}
