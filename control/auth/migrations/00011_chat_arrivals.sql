-- +goose Up
CREATE TABLE chat_arrivals (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    arrived_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id,user_id)
);
CREATE INDEX chat_arrivals_recent ON chat_arrivals(channel_id,arrived_at);

-- +goose Down
DROP TABLE chat_arrivals;
