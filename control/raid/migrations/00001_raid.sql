-- +goose Up
CREATE TABLE raid_settings (
    channel_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    accept text NOT NULL CHECK (accept IN ('all', 'following', 'none'))
);
