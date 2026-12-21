-- +goose Up
-- What each channel was told, for the desk to read back after a reload. Events
-- are removed after 90 days (events.Prune).
CREATE TABLE channel_events (
    id text PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    at timestamptz NOT NULL,
    type text NOT NULL,
    value text NOT NULL
);
CREATE INDEX channel_events_newest ON channel_events (channel_id, at DESC);

-- +goose Down
DROP TABLE channel_events;
