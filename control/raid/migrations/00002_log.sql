-- +goose Up
CREATE TABLE raid_channels (
    channel_id uuid REFERENCES users(id) ON DELETE CASCADE,
    peer_id uuid REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (channel_id, peer_id),
    CHECK (channel_id <> peer_id),
    incoming bigint NOT NULL DEFAULT 0,
    outgoing bigint NOT NULL DEFAULT 0,
    last_in timestamptz,
    last_out timestamptz,
    tags text[] NOT NULL DEFAULT '{}',
    notes text NOT NULL DEFAULT ''
);

CREATE TABLE raids (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id uuid NOT NULL,
    peer_id uuid NOT NULL,
    FOREIGN KEY (channel_id, peer_id) REFERENCES raid_channels ON DELETE CASCADE,
    direction text NOT NULL CHECK (direction IN ('in','out')),
    viewers integer NOT NULL CHECK (viewers >= 0),
    category text NOT NULL,
    title text NOT NULL,
    manual boolean NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX raids_recent ON raids(channel_id, id DESC);
