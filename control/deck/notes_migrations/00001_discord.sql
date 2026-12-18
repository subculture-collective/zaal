-- +goose Up
CREATE TABLE deck_discord (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    sealed_url bytea NOT NULL
);

-- +goose Down
DROP TABLE deck_discord;
