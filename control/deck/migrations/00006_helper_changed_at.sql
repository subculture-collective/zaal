-- +goose Up
-- When a helper's permissions were last set, for the desk's roles table. Earlier rows have no
-- date: the default is set afterwards so that they are not dated to the upgrade.
ALTER TABLE deck_helpers ADD COLUMN changed_at timestamptz;
ALTER TABLE deck_helpers ALTER COLUMN changed_at SET DEFAULT now();

-- +goose Down
ALTER TABLE deck_helpers DROP COLUMN changed_at;
