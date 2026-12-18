-- +goose Up
CREATE TABLE playlists (
    id text PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    title text NOT NULL,
    visibility text NOT NULL CHECK (visibility IN ('private','unlisted','public')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX playlists_owner ON playlists(owner_id, created_at DESC);

CREATE TABLE playlist_items (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    playlist_id text NOT NULL REFERENCES playlists ON DELETE CASCADE,
    position integer NOT NULL CHECK (position > 0),
    clip_id text REFERENCES clips ON DELETE CASCADE,
    broadcast text,
    recording text,
    start_ms bigint,
    end_ms bigint,
    CHECK ((clip_id IS NOT NULL AND num_nonnulls(broadcast, recording, start_ms, end_ms)=0)
        OR (clip_id IS NULL AND num_nonnulls(broadcast, recording, start_ms, end_ms)=4
            AND start_ms >= 0 AND end_ms > start_ms)),
    UNIQUE (playlist_id, position) DEFERRABLE INITIALLY IMMEDIATE
);

-- +goose Down
DROP TABLE playlist_items;
DROP TABLE playlists;
