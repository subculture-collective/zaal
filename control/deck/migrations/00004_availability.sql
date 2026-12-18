-- +goose Up
CREATE TABLE deck_availability (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('green', 'yellow', 'red')),
    note text NOT NULL CHECK (char_length(note) <= 200),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (channel_id, user_id)
);

-- +goose Down
DROP TABLE deck_availability;
