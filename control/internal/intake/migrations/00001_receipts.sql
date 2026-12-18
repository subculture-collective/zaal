-- +goose Up
-- The command and the receipt commit together. Keep only the opaque message ID.
CREATE TABLE chat_intake_receipts (
    message_id text PRIMARY KEY,
    handled_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_intake_expiry ON chat_intake_receipts (handled_at);

-- +goose Down
DROP TABLE chat_intake_receipts;
