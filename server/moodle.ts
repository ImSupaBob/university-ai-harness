import type { MoodleData } from "../shared/moodle.js";

export const moodleTool = {
  key: "builtin:moodle",
  label: "Moodle (demo)",
  description: "Read sample Moodle courses and their recorded classes and deadlines. Omit courseId to list all sample courses and events.",
  schema: {
    type: "object",
    properties: { courseId: { type: "string", maxLength: 64 } },
    additionalProperties: false,
  },
};

const courses: MoodleData["courses"] = [
  { id: "algorithms", title: "Algorithms and Data Structures", description: "Recursion, trees, hash tables and graph traversal." },
  { id: "databases", title: "Databases", description: "Relational databases, SQL joins and normal forms." },
  { id: "discrete-math", title: "Discrete Mathematics", description: "Graphs, combinatorics and the binomial theorem." },
];

const events: MoodleData["events"] = [
  { courseId: "algorithms", date: "2026-11-05", time: "10:15", title: "Lecture 3: Hash Tables", type: "class" },
  { courseId: "algorithms", date: "2026-11-12", time: "23:59", title: "Lab 1 submission", type: "deadline" },
  { courseId: "algorithms", date: "2026-11-19", time: "10:15", title: "Lecture 4: Recursion and Trees", type: "class" },
  { courseId: "databases", date: "2026-11-25", time: "14:00", title: "Consultation: Joins and Grouping", type: "class" },
  { courseId: "algorithms", date: "2026-11-30", time: "23:59", title: "Lab 2 deadline: Recursion", type: "deadline" },
  { courseId: "discrete-math", date: "2026-12-04", time: "12:00", title: "Practical: Graphs and Dijkstra", type: "class" },
  { courseId: "algorithms", date: "2026-12-11", time: "23:59", title: "Lab 3 deadline: Trees", type: "deadline" },
  { courseId: "discrete-math", date: "2026-12-18", time: "10:15", title: "Module test", type: "deadline" },
];

export function readMoodle(courseId?: unknown): MoodleData {
  return {
    source: "demo",
    courses: courseId === undefined ? courses : courses.filter(({ id }) => id === courseId),
    events: courseId === undefined ? events : events.filter((event) => event.courseId === courseId),
  };
}
