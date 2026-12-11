CREATE TABLE installation_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  data jsonb NOT NULL
);
