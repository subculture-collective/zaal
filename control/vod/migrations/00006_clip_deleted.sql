-- +goose Up
-- A clip its maker or its channel's streamer deleted (#389). It is gone like a
-- clip whose recording was deleted: gone_at is set too, so every list that
-- leaves out gone clips leaves it out, and the sweep deletes the row 30 days
-- later. deleted_at only says why, so its page can say "deleted" and not
-- "its recording was deleted".
ALTER TABLE clips ADD COLUMN deleted_at timestamptz;

-- +goose Down
ALTER TABLE clips DROP COLUMN deleted_at;
