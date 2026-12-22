-- +goose Up
-- An uploaded banner, stored like the avatar, and the channel page's accent colour (#789).
ALTER TABLE channel_info ADD COLUMN banner_file text NOT NULL DEFAULT '';
ALTER TABLE channel_info ADD COLUMN accent text NOT NULL DEFAULT '';
