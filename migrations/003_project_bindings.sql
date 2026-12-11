ALTER TABLE bindings DROP CONSTRAINT bindings_check;
ALTER TABLE bindings ADD CONSTRAINT bindings_identity CHECK (COALESCE(data->>'id', data->>'userId') = id);
