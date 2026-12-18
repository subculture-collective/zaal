-- +goose Up
CREATE TABLE deck_quick_add (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    token_hash bytea,
    additions timestamptz[] NOT NULL DEFAULT '{}'
);

-- +goose Down
DROP TABLE deck_quick_add;
