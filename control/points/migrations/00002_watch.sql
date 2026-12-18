-- +goose Up
CREATE TABLE point_watch (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    started_at timestamptz NOT NULL,
    last_seen timestamptz NOT NULL,
    watched_ms integer NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX point_watch_hour ON point_ledger(channel_id,user_id,created_at) WHERE reason='watch';

-- +goose Down
DROP INDEX point_watch_hour;
DROP TABLE point_watch;
