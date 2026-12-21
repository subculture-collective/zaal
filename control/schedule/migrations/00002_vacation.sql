-- +goose Up
-- One break per channel. Entries inside it are kept, and only hidden.
CREATE TABLE schedule_vacations (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at > starts_at)
);

-- +goose Down
DROP TABLE schedule_vacations;
