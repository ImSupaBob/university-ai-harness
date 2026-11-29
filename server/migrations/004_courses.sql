CREATE TABLE courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  moodle_id text
);
CREATE TABLE course_members (
  course_id uuid REFERENCES courses ON DELETE CASCADE,
  account_id uuid REFERENCES accounts ON DELETE CASCADE,
  PRIMARY KEY (course_id, account_id)
);
CREATE INDEX course_members_by_account ON course_members(account_id, course_id);
CREATE TABLE course_agents (
  course_id uuid REFERENCES courses ON DELETE CASCADE,
  agent_id uuid REFERENCES agents ON DELETE CASCADE,
  PRIMARY KEY (course_id, agent_id)
);
ALTER TABLE conversations ADD COLUMN course_id uuid REFERENCES courses;
CREATE INDEX conversations_by_course ON conversations(course_id, updated_at DESC) WHERE course_id IS NOT NULL;
ALTER TABLE agents ADD COLUMN teacher_id uuid REFERENCES accounts;
CREATE INDEX agents_by_teacher ON agents(teacher_id) WHERE teacher_id IS NOT NULL;
