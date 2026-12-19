-- +goose Up
-- No chat text, moderator notes or score snapshots. An exclusion takes
-- precedence over a confirmation even if two reviewers act concurrently.
CREATE TABLE reputation_audit (
    account_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    admin_id uuid REFERENCES users ON DELETE SET NULL,
    at timestamptz NOT NULL DEFAULT now(),
    action text NOT NULL CHECK (action IN ('read','confirm','exclude')),
    source text,
    CHECK ((action='read') = (source IS NULL)),
    UNIQUE (account_id,source,action)
);
CREATE INDEX reputation_expiry ON reputation_audit(at);

-- +goose Down
DROP TABLE reputation_audit;
