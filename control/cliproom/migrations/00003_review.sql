-- +goose Up
-- Unmoved items keep their submission order, including inserts from older servers.
ALTER TABLE cliproom_items
    ADD COLUMN position bigint,
    ADD COLUMN playing boolean NOT NULL DEFAULT false CHECK (NOT playing OR approved);
CREATE UNIQUE INDEX cliproom_one_playing ON cliproom_items(channel_id) WHERE playing;

-- +goose Down
DROP INDEX cliproom_one_playing;
ALTER TABLE cliproom_items DROP COLUMN playing, DROP COLUMN position;
