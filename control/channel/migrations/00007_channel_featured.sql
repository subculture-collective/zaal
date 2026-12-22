-- +goose Up
-- What the channel page's home tab shows first, and the channels it suggests (#790). featured_id
-- is a playlist's, a clip's or one of the channel's recordings' id; suggested holds account ids.
ALTER TABLE channel_info ADD COLUMN featured_kind text NOT NULL DEFAULT '';
ALTER TABLE channel_info ADD COLUMN featured_id text NOT NULL DEFAULT '';
ALTER TABLE channel_info ADD COLUMN suggested uuid[] NOT NULL DEFAULT '{}';
