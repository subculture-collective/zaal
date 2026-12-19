-- +goose Up
-- A preview has no start time. Confirmation fixes the start and scheduled expiry.
-- Keep the private lifecycle record after removing the match material.
CREATE TABLE ip_bans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor uuid NOT NULL,
    reason text NOT NULL CHECK (reason IN ('Repeated harassment', 'Repeated spam', 'Repeated ban evasion')),
    minutes integer NOT NULL CHECK (minutes BETWEEN 5 AND 1440),
    tag bytea CHECK (octet_length(tag) = 32),
    previewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    created_at timestamptz,
    expires_at timestamptz,
    expired_at timestamptz,
    revoked_at timestamptz,
    revoked_by text
);
CREATE UNIQUE INDEX ip_bans_active ON ip_bans(tag) WHERE created_at IS NOT NULL AND tag IS NOT NULL;

-- +goose Down
DROP TABLE ip_bans;
