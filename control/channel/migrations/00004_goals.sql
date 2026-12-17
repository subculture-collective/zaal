-- +goose Up
CREATE TABLE channel_goals (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    settings jsonb NOT NULL
);

-- +goose Down
DROP TABLE channel_goals;
