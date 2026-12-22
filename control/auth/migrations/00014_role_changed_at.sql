-- +goose Up
-- When a role was last given, for the desk's roles table. Grants made before this have no date:
-- the default is set afterwards so that they are not dated to the upgrade.
ALTER TABLE channel_moderators ADD COLUMN changed_at timestamptz;
ALTER TABLE channel_moderators ALTER COLUMN changed_at SET DEFAULT now();
ALTER TABLE channel_vips ADD COLUMN changed_at timestamptz;
ALTER TABLE channel_vips ALTER COLUMN changed_at SET DEFAULT now();

-- +goose Down
ALTER TABLE channel_moderators DROP COLUMN changed_at;
ALTER TABLE channel_vips DROP COLUMN changed_at;
