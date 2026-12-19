-- +goose Up
-- Losing these short-lived hints on crash is preferable to archiving them in WAL.
CREATE UNLOGGED TABLE address_observations (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    address_tag bytea NOT NULL CHECK (octet_length(address_tag) = 32),
    observed_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX address_observations_time ON address_observations (observed_at);

-- +goose Down
DROP TABLE address_observations;
