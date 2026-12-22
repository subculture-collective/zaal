-- +goose Up
-- The images and sounds a streamer uploaded for alerts. The objects are in the emote bucket;
-- channel_alerts.settings names the files in use.
CREATE TABLE channel_alert_media (
	user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	file text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (user_id, file)
);
