-- +goose Up
CREATE TABLE cliproom_windows (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    opened_at timestamptz,
    ends_at timestamptz,
    automatic boolean NOT NULL DEFAULT false
);
ALTER TABLE cliproom_items ADD COLUMN approved boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE cliproom_items DROP COLUMN approved;
DROP TABLE cliproom_windows;
