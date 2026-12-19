-- +goose Up
-- A decision is also the suppression record. Never copy address tags or chat.
CREATE TABLE evasion_decisions (
    channel text NOT NULL,
    ban_revision bigint NOT NULL,
    banned_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    candidate_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    reviewer_id uuid REFERENCES users ON DELETE SET NULL,
    decision text NOT NULL CHECK (decision IN ('dismiss', 'confirm')),
    decided_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (channel, ban_revision, banned_id, candidate_id)
);

-- +goose Down
DROP TABLE evasion_decisions;
