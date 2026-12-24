-- +goose Up
-- Uploading recordings to the streamer's own YouTube channel (#897). Tokens and upload addresses
-- are sealed: see youtube.go. `problem` is set when YouTube stops taking the token, and says what
-- to do; until the streamer links again, nothing is uploaded.
CREATE TABLE youtube_links (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    channel_id text NOT NULL,
    channel_title text NOT NULL,
    sealed_token bytea NOT NULL,
    -- Recordings that end after auto_since are uploaded by themselves; null is off.
    auto_since timestamptz,
    privacy text NOT NULL DEFAULT 'private' CHECK (privacy IN ('private', 'unlisted', 'public')),
    problem text
);

-- One row for each recording sent, or to be sent. A row goes with its recording only while the
-- upload has not finished.
CREATE TABLE youtube_uploads (
    broadcast text NOT NULL,
    recording text NOT NULL,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- processing: YouTube has all of it and has not said yet that it plays.
    -- dropped: its streamer took it back, and it goes only when they ask.
    state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'uploading', 'processing', 'done', 'failed', 'dropped')),
    -- Another one with each change from outside, which ends what is under way for the row.
    job uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    -- Whether it is sent because the streamer turned on automatic uploads.
    by_itself boolean NOT NULL DEFAULT false,
    privacy text NOT NULL,
    -- Where YouTube takes the rest of this file, how much it has, and of how much.
    sealed_session bytea,
    sent bigint NOT NULL DEFAULT 0,
    size bigint NOT NULL DEFAULT 0,
    video_id text,
    -- Why it waits or failed, for the streamer.
    note text,
    attempts integer NOT NULL DEFAULT 0,
    next_at timestamptz NOT NULL,
    PRIMARY KEY (broadcast, recording)
);

CREATE INDEX youtube_uploads_next ON youtube_uploads (next_at) WHERE state IN ('waiting', 'uploading', 'processing');

-- +goose Down
DROP TABLE youtube_uploads;
DROP TABLE youtube_links;
