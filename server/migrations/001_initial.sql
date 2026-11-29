CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','user')),
  active boolean NOT NULL DEFAULT true,
  password_hash text
);
CREATE TABLE account_tokens (
  digest text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account ON sessions (account_id);
CREATE TABLE models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spec jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  connection text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE tools (
  key text PRIMARY KEY,
  server_id uuid REFERENCES mcp_servers ON DELETE CASCADE,
  remote_name text,
  label text NOT NULL,
  description text NOT NULL,
  schema jsonb NOT NULL,
  fingerprint text NOT NULL,
  read_only boolean NOT NULL DEFAULT false,
  policy text CHECK (policy IN ('allow','approval','deny')),
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  revision integer NOT NULL,
  description text NOT NULL,
  instructions text NOT NULL,
  files jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, revision)
);
CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft jsonb NOT NULL,
  draft_revision integer NOT NULL DEFAULT 1,
  access_mode text NOT NULL DEFAULT 'selected' CHECK (access_mode IN ('all','selected')),
  published_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents ON DELETE CASCADE,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(agent_id, version),
  UNIQUE(agent_id, id)
);
ALTER TABLE agents ADD CONSTRAINT agents_current_version FOREIGN KEY (id, published_id) REFERENCES agent_versions(agent_id, id);
CREATE TABLE agent_access (
  agent_id uuid REFERENCES agents ON DELETE CASCADE,
  account_id uuid REFERENCES accounts ON DELETE CASCADE,
  PRIMARY KEY (agent_id, account_id)
);
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents,
  owner_id uuid NOT NULL REFERENCES accounts,
  label text NOT NULL,
  preview boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, agent_id, owner_id)
);
CREATE INDEX conversations_owner ON conversations(owner_id, updated_at DESC);
CREATE TABLE messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation ON messages(conversation_id, id);
CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  version_id uuid REFERENCES agent_versions,
  preview boolean NOT NULL,
  request_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','waiting','completed','failed','cancelled','interrupted')),
  snapshot jsonb NOT NULL,
  state jsonb NOT NULL,
  pending jsonb,
  approval_expires_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(conversation_id, request_id),
  FOREIGN KEY (conversation_id, agent_id, owner_id) REFERENCES conversations(id, agent_id, owner_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX one_live_run ON runs(conversation_id) WHERE status IN ('queued','running','waiting');
CREATE INDEX runs_queue ON runs(created_at) WHERE status = 'queued';
CREATE INDEX runs_waiting ON runs(approval_expires_at) WHERE status = 'waiting';
CREATE TABLE run_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  type text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_events_cursor ON run_events(run_id, seq);
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  entity_id text NOT NULL,
  action text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
