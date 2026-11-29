ALTER TABLE agents ADD COLUMN archived_at timestamptz;
ALTER TABLE models ADD COLUMN teacher_id uuid REFERENCES accounts;
ALTER TABLE models ADD COLUMN archived_at timestamptz;
CREATE INDEX models_by_teacher ON models(teacher_id) WHERE teacher_id IS NOT NULL AND archived_at IS NULL;
