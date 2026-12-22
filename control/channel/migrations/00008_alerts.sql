-- +goose Up
-- What the streamer chose for on-stream alerts. No row means the defaults.
CREATE TABLE channel_alerts (
	user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
	settings jsonb NOT NULL
);
