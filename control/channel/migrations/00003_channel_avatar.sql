-- +goose Up
-- The channel's uploaded avatar (control/channel): the name of its object in the emote bucket,
-- under avatars/<channel>/. It changes with every upload. While it is empty, the channel shows
-- avatar_url, a URL pasted before uploads existed, which nothing writes any more; an upload or a
-- removal clears both.
ALTER TABLE channel_info
    ADD COLUMN avatar_file text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE channel_info
    DROP COLUMN avatar_file;
