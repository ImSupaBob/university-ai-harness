import { z } from "zod";
import { id, label, type Account, type CourseAdmin, type CourseSummary } from "../shared/contracts.js";
import { audit, transaction, type Database } from "./db.js";
import { invalid, missing } from "./http-errors.js";
import { readMoodle } from "./moodle.js";

const fields = 'c.id,c.title,c.description,c.moodle_id AS "moodleId"';
const courseSpec = z.object({
  title: label,
  description: z.string().trim().max(280).default(""),
  moodleId: z.string().trim().max(64).nullable().default(null),
  teacherIds: z.array(id).max(100),
  studentIds: z.array(id).max(1000),
  agentIds: z.array(id).max(100),
});

export class Courses {
  constructor(private db: Database) {}

  async moodleIds(account: string) {
    const { rows } = await this.db.query<{ moodle_id: string }>(`
      SELECT DISTINCT c.moodle_id FROM courses c JOIN course_members m ON m.course_id=c.id
      WHERE m.account_id=$1 AND c.moodle_id IS NOT NULL`, [account]);
    return rows.map(({ moodle_id }) => moodle_id);
  }

  async listFor(user: Account) {
    return (await this.db.query<CourseSummary>(`
      SELECT ${fields},
        ARRAY(SELECT u.email FROM course_members m JOIN accounts u ON u.id=m.account_id
          WHERE m.course_id=c.id AND u.active AND u.role='teacher' ORDER BY u.email) AS teachers,
        (SELECT count(*)::int FROM course_members m JOIN accounts u ON u.id=m.account_id
          WHERE m.course_id=c.id AND u.active AND u.role IN ('student','user')) AS "studentCount",
        coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'label',v.snapshot->'config'->>'label',
          'description',v.snapshot->'config'->>'description') ORDER BY v.snapshot->'config'->>'label')
          FROM course_agents g JOIN agents a ON a.id=g.agent_id JOIN agent_versions v ON v.id=a.published_id WHERE g.course_id=c.id), '[]') AS agents
      FROM courses c JOIN course_members own ON own.course_id=c.id AND own.account_id=$1 ORDER BY c.title,c.id
    `, [user.id])).rows;
  }

  async adminList() {
    return (await this.db.query<CourseAdmin>(`
      SELECT ${fields},
        ARRAY(SELECT u.id FROM course_members m JOIN accounts u ON u.id=m.account_id WHERE m.course_id=c.id AND u.role='teacher' ORDER BY u.email) AS "teacherIds",
        ARRAY(SELECT u.id FROM course_members m JOIN accounts u ON u.id=m.account_id WHERE m.course_id=c.id AND u.role IN ('student','user') ORDER BY u.email) AS "studentIds",
        ARRAY(SELECT agent_id FROM course_agents WHERE course_id=c.id ORDER BY agent_id) AS "agentIds"
      FROM courses c ORDER BY c.title,c.id
    `)).rows;
  }

  async save(actor: string, body: unknown, course?: string) {
    const input = courseSpec.parse(body);
    const teachers = [...new Set(input.teacherIds)];
    const students = [...new Set(input.studentIds)];
    const agents = [...new Set(input.agentIds)];
    if (input.moodleId && !readMoodle(input.moodleId).courses.length) throw invalid("Choose a sample Moodle course from the list.");
    return transaction(this.db, async (client) => {
      const members = await client.query("SELECT id FROM accounts WHERE (id=ANY($1::uuid[]) AND role='teacher') OR (id=ANY($2::uuid[]) AND role IN ('student','user'))", [teachers, students]);
      if (members.rowCount !== teachers.length + students.length) throw invalid("Choose accounts with the correct course roles.");
      const selected = await client.query("SELECT id FROM agents WHERE id=ANY($1::uuid[]) AND archived_at IS NULL ORDER BY id FOR SHARE", [agents]);
      if (selected.rowCount !== agents.length) throw invalid("An agent in the selection is unavailable.");
      const values = [input.title, input.description, input.moodleId];
      const result = course === undefined
        ? await client.query<{ id: string }>("INSERT INTO courses(title,description,moodle_id) VALUES($1,$2,$3) RETURNING id", values)
        : await client.query<{ id: string }>("UPDATE courses SET title=$1,description=$2,moodle_id=$3 WHERE id=$4 RETURNING id", [...values, id.parse(course)]);
      const saved = result.rows[0];
      if (!saved) throw missing("Course not found.");
      await client.query("DELETE FROM course_members WHERE course_id=$1", [saved.id]);
      await client.query("INSERT INTO course_members(course_id,account_id) SELECT $1,unnest($2::uuid[])", [saved.id, [...teachers, ...students]]);
      await client.query("DELETE FROM course_agents WHERE course_id=$1", [saved.id]);
      await client.query("INSERT INTO course_agents(course_id,agent_id) SELECT $1,unnest($2::uuid[])", [saved.id, agents]);
      await audit(client, actor, saved.id, course === undefined ? "course.created" : "course.updated");
      return saved;
    });
  }
}
