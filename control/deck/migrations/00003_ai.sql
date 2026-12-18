-- +goose Up
CREATE TABLE channel_ai (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    enabled_by uuid REFERENCES users ON DELETE SET NULL,
    enabled_at timestamptz
);

-- Only approvals made while both switches are on can enter the queue.
ALTER TABLE deck_items ADD COLUMN ai_pending boolean NOT NULL DEFAULT false;
CREATE INDEX deck_ai_pending ON deck_items (approved_at, id)
    WHERE ai_pending AND status='approved';

-- +goose Down
ALTER TABLE deck_items DROP COLUMN ai_pending;
DROP TABLE channel_ai;
