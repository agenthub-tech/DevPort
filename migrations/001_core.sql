CREATE TABLE model_connections (
  id text PRIMARY KEY,
  current_version integer NOT NULL CHECK (current_version > 0)
);
CREATE TABLE model_connection_versions (
  connection_id text NOT NULL REFERENCES model_connections(id) DEFERRABLE INITIALLY DEFERRED,
  version integer NOT NULL CHECK (version > 0),
  data jsonb NOT NULL CHECK (data->>'id' = connection_id AND (data->>'version')::integer = version AND data ? 'secret' AND NOT data ? 'apiKey'),
  PRIMARY KEY (connection_id, version)
);
ALTER TABLE model_connections ADD CONSTRAINT current_model_version FOREIGN KEY (id, current_version) REFERENCES model_connection_versions(connection_id, version) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE projects (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data ? 'id' AND data->>'id' = id),
  model_connection_id text GENERATED ALWAYS AS (NULLIF(data->>'modelConnectionId', '')) STORED REFERENCES model_connections(id) DEFERRABLE INITIALLY DEFERRED,
  workspace_id text GENERATED ALWAYS AS (data->>'workspaceId') STORED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE workspaces (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data ? 'id' AND data->>'id' = id),
  project_id text GENERATED ALWAYS AS (data->>'projectId') STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE projects ADD CONSTRAINT project_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE conversations (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data ? 'id' AND data->>'id' = id),
  project_id text GENERATED ALWAYS AS (data->>'projectId') STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX conversation_route ON conversations (project_id, (data->>'userId'), (data->>'externalId'), (data->>'source'));
CREATE TABLE tasks (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data ? 'id' AND data->>'id' = id),
  project_id text GENERATED ALWAYS AS (data->>'projectId') STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  workspace_id text GENERATED ALWAYS AS (data->>'workspaceId') STORED NOT NULL REFERENCES workspaces(id) DEFERRABLE INITIALLY DEFERRED,
  conversation_id text GENERATED ALWAYS AS (data->>'conversationId') STORED NOT NULL REFERENCES conversations(id) DEFERRABLE INITIALLY DEFERRED,
  model_connection_id text GENERATED ALWAYS AS (data#>>'{modelConnection,id}') STORED,
  model_version integer GENERATED ALWAYS AS ((data#>>'{modelConnection,version}')::integer) STORED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (model_connection_id, model_version) REFERENCES model_connection_versions(connection_id, version) MATCH FULL DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX task_history ON tasks (project_id, position DESC);
CREATE INDEX task_status ON tasks ((data->>'status'));
CREATE TABLE approvals (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data ? 'id' AND data->>'id' = id),
  task_id text GENERATED ALWAYS AS (data->>'taskId') STORED NOT NULL REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pending_approvals ON approvals ((data->>'status'), task_id);
CREATE TABLE messages (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL,
  task_id text GENERATED ALWAYS AS (data->>'taskId') STORED NOT NULL REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED,
  source text GENERATED ALWAYS AS (data->>'source') STORED NOT NULL,
  user_id text GENERATED ALWAYS AS (data->>'userId') STORED NOT NULL,
  message_id text GENERATED ALWAYS AS (data->>'messageId') STORED NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source, user_id, message_id)
);
CREATE TABLE bindings (
  id text PRIMARY KEY,
  position bigint NOT NULL,
  data jsonb NOT NULL CHECK (data->>'userId' = id),
  project_id text GENERATED ALWAYS AS (data->>'projectId') STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE legacy_imports (
  digest text PRIMARY KEY,
  source text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  counts jsonb NOT NULL
);
