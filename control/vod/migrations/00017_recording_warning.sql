-- +goose Up
-- Streamers are warned before a recording goes (#898): `warn` is whether by email too, and
-- `warned_at` when the email that named the recording was sent. The limits match the bucket's own
-- rule: 60 days and "until I delete them" were 30 all along.
ALTER TABLE recording_retention DROP CONSTRAINT recording_retention_days_check;
UPDATE recording_retention SET days = 30 WHERE days NOT IN (7, 14);
ALTER TABLE recording_retention ADD CONSTRAINT recording_retention_days_check CHECK (days IN (7, 14, 30));
ALTER TABLE recording_retention ADD COLUMN warn boolean NOT NULL DEFAULT true;
ALTER TABLE recording_stats ADD COLUMN warned_at timestamptz;

-- +goose Down
ALTER TABLE recording_stats DROP COLUMN warned_at;
ALTER TABLE recording_retention DROP COLUMN warn;
ALTER TABLE recording_retention DROP CONSTRAINT recording_retention_days_check;
UPDATE recording_retention SET days = 0 WHERE days = 30;
ALTER TABLE recording_retention ADD CONSTRAINT recording_retention_days_check CHECK (days IN (0, 7, 14, 60));
