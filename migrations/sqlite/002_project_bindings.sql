CREATE TABLE project_bindings (
  id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data) AND COALESCE(json_extract(data, '$.id'), json_extract(data, '$.userId')) = id),
  project_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.projectId')) STORED NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO project_bindings(id, position, data) SELECT id, position, data FROM bindings;
DROP TABLE bindings;
ALTER TABLE project_bindings RENAME TO bindings;
