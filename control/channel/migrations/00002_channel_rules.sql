-- +goose Up
-- The channel's chat rules (control/channel): text the streamer writes, which chat shows a
-- viewer before their first message. rules_version counts the saves that changed the text, so a
-- browser that agreed to an earlier version asks again; it is 0 while the channel has never had
-- rules.
ALTER TABLE channel_info
    ADD COLUMN rules         text NOT NULL DEFAULT '',
    ADD COLUMN rules_version integer NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE channel_info
    DROP COLUMN rules_version,
    DROP COLUMN rules;
