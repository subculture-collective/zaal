-- +goose Up
CREATE TABLE channel_polls (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    question text NOT NULL,
    choices text[] NOT NULL CHECK (cardinality(choices) BETWEEN 2 AND 5),
    cost integer NOT NULL CHECK (cost >= 0),
    ends_at timestamptz NOT NULL
);
CREATE INDEX channel_poll_latest ON channel_polls (channel_id, ends_at DESC);

CREATE TABLE poll_votes (
    poll_id uuid REFERENCES channel_polls ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    request_id uuid,
    choice integer NOT NULL CHECK (choice BETWEEN 0 AND 4),
    extra boolean NOT NULL,
    PRIMARY KEY (poll_id, user_id, request_id)
);
CREATE UNIQUE INDEX poll_free_vote ON poll_votes (poll_id, user_id) WHERE NOT extra;

-- +goose Down
DROP TABLE poll_votes, channel_polls;
