-- +goose Up
-- When each streamer last looked at what happened on their channel, so the
-- bell's unread count is the same on every device.
CREATE TABLE channel_events_seen (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    seen timestamptz NOT NULL
);

-- +goose Down
DROP TABLE channel_events_seen;
