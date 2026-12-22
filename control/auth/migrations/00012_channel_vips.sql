-- +goose Up
-- Viewers a streamer trusts. A VIP skips some chat limits and moderates nothing,
-- so CanModerate does not read this table.
CREATE TABLE channel_vips (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (channel_id, user_id),
    CHECK (channel_id <> user_id)
);

-- +goose Down
DROP TABLE channel_vips;
