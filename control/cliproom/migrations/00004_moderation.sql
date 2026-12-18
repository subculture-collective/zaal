-- +goose Up
-- Old rows lack receive times. Do not replay pre-migration restrictions
-- against them when the moderation consumer starts for the first time.
ALTER TABLE cliproom_items ADD COLUMN submitted_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE cliproom_last_submission ADD COLUMN cleared_through timestamptz NOT NULL DEFAULT '-infinity';

-- +goose Down
ALTER TABLE cliproom_last_submission DROP COLUMN cleared_through;
ALTER TABLE cliproom_items DROP COLUMN submitted_at;
