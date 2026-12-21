-- +goose Up
-- One row for each live broadcast (control/history), and its totals by minute.
-- They hold counts only, nothing about who watched or wrote. They are keyed by
-- broadcast name, like recording_stats, and like its rows are never pruned, so
-- they outlive the players' QoE events.
CREATE TABLE broadcast_sessions (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    broadcast  text NOT NULL,
    -- When the directory first saw the broadcast announced.
    started_at timestamptz NOT NULL,
    -- When it was last seen live.
    seen_at    timestamptz NOT NULL,
    -- Null while the broadcast is live.
    ended_at   timestamptz,
    -- What the channel said when the row was made; empty if unset.
    title      text NOT NULL,
    category   text NOT NULL,
    -- Null when the broadcast was not recorded.
    recording  text
);

CREATE UNIQUE INDEX broadcast_sessions_open ON broadcast_sessions (broadcast) WHERE ended_at IS NULL;
CREATE INDEX broadcast_sessions_started ON broadcast_sessions (broadcast, started_at DESC);

CREATE TABLE broadcast_minutes (
    session_id    bigint NOT NULL REFERENCES broadcast_sessions ON DELETE CASCADE,
    minute        timestamptz NOT NULL,
    -- The most viewers counted at once in the minute.
    viewers       integer NOT NULL,
    -- Null until the minute is counted, a few minutes after it ends.
    follows       integer,
    clips         integer,
    -- Null until counted, and then if the chat could not be read.
    chat_messages integer,
    PRIMARY KEY (session_id, minute)
);

CREATE INDEX broadcast_minutes_uncounted ON broadcast_minutes (minute) WHERE follows IS NULL;

-- +goose Down
DROP TABLE broadcast_minutes;
DROP TABLE broadcast_sessions;
