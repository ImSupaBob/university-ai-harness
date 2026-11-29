CREATE TABLE workspaces (
  conversation_id uuid PRIMARY KEY REFERENCES conversations ON DELETE CASCADE,
  files jsonb NOT NULL
);
