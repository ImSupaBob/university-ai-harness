import { useEffect, useState } from "react";
import type { MoodleData } from "../shared/moodle.js";
import { api, errorText } from "./api";
import { Empty, Heading, Notice, Panel } from "./ui";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthFormat = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });
const dateFor = (date: string) => new Date(date + "T00:00:00Z");

export function Calendar({ teaching }: { teaching: boolean }) {
  const [data, setData] = useState<MoodleData | null>(null);
  const [error, setError] = useState("");
  const [monthIndex, setMonthIndex] = useState(0);
  const [selectedDay, setSelectedDay] = useState(1);
  const [filter, setFilter] = useState<"all" | "deadline" | "class">("all");

  useEffect(() => {
    let active = true;
    void api<MoodleData>("/calendar").then((result) => {
      if (!active) return;
      setData(result);
      const now = new Date().toISOString().slice(0, 10);
      const next = result.events.find(({ date }) => date >= now) ?? result.events[0];
      if (next) {
        const months = [...new Set(result.events.map(({ date }) => date.slice(0, 7)))];
        setMonthIndex(months.indexOf(next.date.slice(0, 7)));
        setSelectedDay(Number(next.date.slice(-2)));
      }
    }).catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, []);

  const months = [...new Set(data?.events.map(({ date }) => date.slice(0, 7)))];
  const month = months[monthIndex];
  const first = month ? dateFor(month + "-01") : null;
  const days = first ? new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate() : 0;
  const offset = first ? (first.getUTCDay() + 6) % 7 : 0;
  const dateAt = (day: number) => month + "-" + String(day).padStart(2, "0");
  const monthEvents = data?.events.filter((event) => event.date.startsWith(month) && (filter === "all" || event.type === filter)) ?? [];
  const dayEvents = monthEvents.filter((event) => event.date === dateAt(selectedDay));
  const filters = [["all", "All events"], ["deadline", "Deadlines"], ["class", teaching ? "Classes" : "Lectures and practicals"]] as const;

  function changeMonth(next: number) {
    setMonthIndex(next);
    setSelectedDay(1);
  }

  return <div className="page catalogue">
    <Panel>
      <Heading title={teaching ? "Teaching Calendar" : "Study calendar and deadlines"} text="Sample classes and deadlines from Moodle." actions={filters.map(([key, title]) =>
        <button key={key} className={filter === key ? "primary" : undefined} aria-pressed={filter === key} onClick={() => setFilter(key)}>{title}</button>)} />
      {error && <Notice kind="error">{error}</Notice>}
      {!data && !error && <Notice>Loading Moodle events…</Notice>}
      {data && !first && <Empty title="No events" text="Moodle did not return any scheduled events." />}
      {first && <div className="calendar-layout">
        <section className="calendar-month" aria-label="Month view">
          <div className="calendar-controls">
            <button onClick={() => changeMonth(monthIndex - 1)} disabled={monthIndex === 0}>← Previous</button>
            <h2 aria-live="polite">{monthFormat.format(first)}</h2>
            <button onClick={() => changeMonth(monthIndex + 1)} disabled={monthIndex === months.length - 1}>Next →</button>
          </div>
          <div className="calendar-grid">
            {weekdays.map((day) => <span className="weekday" key={day}>{day}</span>)}
            {Array.from({ length: offset }, (_, index) => <span aria-hidden="true" key={"offset-" + index} />)}
            {Array.from({ length: days }, (_, index) => {
              const day = index + 1;
              const date = dateAt(day);
              const events = monthEvents.filter((event) => event.date === date);
              return <button className="calendar-day" aria-pressed={selectedDay === day} key={date}
                aria-label={dayFormat.format(dateFor(date)) + (events.length ? ", " + events.length + (events.length === 1 ? " event" : " events") : "")}
                onClick={() => setSelectedDay(day)}>
                <span>{day}</span>
                {events.length > 0 && <span className="calendar-cue" aria-hidden="true">{events[0].title}</span>}
              </button>;
            })}
          </div>
        </section>
        <section className="calendar-agenda" aria-label="Events of the selected day" aria-live="polite">
          <h2>{dayFormat.format(dateFor(dateAt(selectedDay)))}</h2>
          {!dayEvents.length && <p className="muted">No events scheduled for this day.</p>}
          {dayEvents.map((event) => <article key={event.title} className="calendar-event">
            <div><span className={"pill " + (event.type === "deadline" ? "deadline" : "")}>{event.type === "deadline" ? "Deadline" : "Class"}</span><time dateTime={event.date + "T" + event.time}>{event.time}</time></div>
            <h3>{event.title}</h3>
            <small>{data?.courses.find(({ id }) => id === event.courseId)?.title}</small>
          </article>)}
        </section>
      </div>}
    </Panel>
  </div>;
}

const stats = [
  { label: "Independence index", value: "84%", detail: "Solutions without direct answers" },
  { label: "Completed stages", value: "7 / 10", detail: "Checkpoint quizzes passed" },
  { label: "Average hint level", value: "1.4", detail: "Out of a maximum allowed 2.0" },
  { label: "Active study time", value: "9 h 50 min", detail: "During the current study week" },
];
const activity = [45, 80, 60, 110, 95, 130, 70];
const progress = [{ subject: "Algorithms and Data Structures", value: 65 }, { subject: "Databases", value: 40 }, { subject: "Discrete Mathematics", value: 80 }];

export function Statistics() {
  return <div className="page catalogue">
    <Heading title="Study statistics" text="Demo figures for a sample student." />
    <div className="stats-cards">{stats.map(({ label, value, detail }) => <article className="panel stat-card" key={label}>
      <h2>{label}</h2><strong>{value}</strong><small>{detail}</small>
    </article>)}</div>
    <div className="stats-details">
      <Panel title="Activity by weekday (minutes)">
        <div className="activity-chart">{activity.map((minutes, index) => <div className="activity-column" key={weekdays[index]}>
          <strong>{minutes}</strong><progress className="activity-bar" max={140} value={minutes} aria-label={weekdays[index] + ": " + minutes + " minutes"} /><small>{weekdays[index]}</small>
        </div>)}</div>
      </Panel>
      <Panel title="Progress by subject">
        <div className="stack">{progress.map(({ subject, value }) => <label className="subject-progress" key={subject}>
          <span>{subject}</span><strong>{value}%</strong><progress max={100} value={value} />
        </label>)}</div>
      </Panel>
    </div>
  </div>;
}
