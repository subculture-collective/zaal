-- +goose Up
CREATE TABLE channel_moderators (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (channel_id, user_id),
    CHECK (channel_id <> user_id)
);

-- +goose Down
DROP TABLE channel_moderators;
