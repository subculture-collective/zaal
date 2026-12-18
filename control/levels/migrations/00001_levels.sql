-- +goose Up
CREATE TABLE channel_levels (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    labels text[] NOT NULL CHECK (cardinality(labels) = 5),
    leaderboard boolean NOT NULL DEFAULT false
);
CREATE TABLE hidden_levels (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (channel_id, user_id)
);

-- +goose Down
DROP TABLE hidden_levels, channel_levels;
