-- +goose Up
-- A marker the streamer or a moderator added is a chapter with no deck item:
-- its item_id is its own. The column tells the desk which to list.
ALTER TABLE vod_chapters ADD COLUMN marker boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE vod_chapters DROP COLUMN marker;
