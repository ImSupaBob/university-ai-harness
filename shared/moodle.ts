export type MoodleCourse = { id: string; title: string; description: string };
export type MoodleEvent = { courseId: string; date: string; time: string; title: string; type: "class" | "deadline" };
export type MoodleData = { source: "demo"; courses: MoodleCourse[]; events: MoodleEvent[] };
