-- +goose Up
-- A stretch of a recording that its streamer kept and named (#784). It copies no media: it
-- plays from the recording, and goes when the recording is deleted.
CREATE TABLE highlights (
    id         text PRIMARY KEY,
    broadcast  text NOT NULL,
    recording  text NOT NULL,
    title      text NOT NULL,
    start_ms   bigint NOT NULL,
    end_ms     bigint NOT NULL,
    created_at timestamptz NOT NULL,
    CHECK (start_ms >= 0 AND end_ms > start_ms)
);
CREATE INDEX highlights_broadcast ON highlights (broadcast, created_at DESC);

-- +goose Down
DROP TABLE highlights;
