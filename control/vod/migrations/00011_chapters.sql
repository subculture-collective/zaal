-- +goose Up
-- A play may precede the upload of its segment. Until it matches a captured
-- frame it has no recording or offset and is never returned to viewers.
CREATE TABLE vod_chapters (
    item_id uuid PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    broadcast text NOT NULL,
    played_at timestamptz NOT NULL,
    title text NOT NULL,
    recording text,
    offset_ms bigint CHECK (offset_ms >= 0),
    CHECK ((recording IS NULL) = (offset_ms IS NULL))
);
CREATE INDEX vod_chapters_channel ON vod_chapters(channel_id);
CREATE INDEX vod_chapters_recording ON vod_chapters(broadcast, recording, offset_ms);
CREATE INDEX vod_chapters_pending ON vod_chapters(played_at) WHERE recording IS NULL;

-- +goose Down
DROP TABLE vod_chapters;
