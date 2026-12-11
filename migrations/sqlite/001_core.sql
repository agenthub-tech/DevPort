CREATE TABLE model_connections (
  id TEXT PRIMARY KEY NOT NULL,
  current_version INTEGER NOT NULL CHECK(current_version > 0),
  FOREIGN KEY(id, current_version) REFERENCES model_connection_versions(connection_id, version) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE model_connection_versions (
  connection_id TEXT NOT NULL REFERENCES model_connections(id) DEFERRABLE INITIALLY DEFERRED,
  version INTEGER NOT NULL CHECK(version > 0),
  data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = connection_id AND json_extract(data, '$.version') = version AND json_type(data, '$.secret') = 'object' AND json_type(data, '$.apiKey') IS NULL),
  PRIMARY KEY(connection_id, version)
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = id),
  workspace_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.workspaceId')) STORED REFERENCES workspaces(id) DEFERRABLE INITIALLY DEFERRED,
  model_connection_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.modelConnectionId')) STORED REFERENCES model_connections(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = id),
  project_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.projectId')) STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE conversations (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = id),
  project_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.projectId')) STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX conversation_route ON conversations(project_id, json_extract(data, '$.userId'), json_extract(data, '$.externalId'), json_extract(data, '$.source'));
CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = id),
  project_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.projectId')) STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  workspace_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.workspaceId')) STORED NOT NULL REFERENCES workspaces(id) DEFERRABLE INITIALLY DEFERRED,
  conversation_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.conversationId')) STORED NOT NULL REFERENCES conversations(id) DEFERRABLE INITIALLY DEFERRED,
  model_connection_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.modelConnection.id')) STORED,
  model_version INTEGER GENERATED ALWAYS AS (json_extract(data, '$.modelConnection.version')) STORED,
  FOREIGN KEY(model_connection_id, model_version) REFERENCES model_connection_versions(connection_id, version) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX task_history ON tasks(project_id, position DESC);
CREATE INDEX task_status ON tasks(json_extract(data, '$.status'));
CREATE TABLE approvals (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.id') = id),
  task_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.taskId')) STORED NOT NULL REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)),
  task_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.taskId')) STORED NOT NULL REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX message_route ON messages(json_extract(data, '$.source'), json_extract(data, '$.userId'), json_extract(data, '$.messageId'));
CREATE TABLE bindings (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.userId') = id),
  project_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.projectId')) STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE installation_settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL CHECK(json_valid(data)));
