-- +goose Up
-- Where each broadcast's viewers came from, by minute (control/directory). Counts
-- only: an outside site is its registrable domain, never an address, and nothing
-- says which viewer came.
CREATE TABLE broadcast_sources (
    session_id bigint NOT NULL REFERENCES broadcast_sessions ON DELETE CASCADE,
    minute     timestamptz NOT NULL,
    -- home, browse, following, reminder, raid, link, zaal or outside.
    source     text NOT NULL,
    -- The outside site's domain; empty for the other sources.
    domain     text NOT NULL,
    viewers    integer NOT NULL,
    PRIMARY KEY (session_id, minute, source, domain)
);

-- +goose Down
DROP TABLE broadcast_sources;
