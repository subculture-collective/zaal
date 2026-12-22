-- +goose Up
-- What the streamer did to a recording from the desk (#765). A hidden one plays only for them
-- and admins. A deleted one is off every list; its objects are removed from the bucket, except
-- those that clips still play, and purged_at is set once none are left.
ALTER TABLE recording_stats
    ADD COLUMN hidden_at  timestamptz,
    ADD COLUMN deleted_at timestamptz,
    ADD COLUMN purged_at  timestamptz;

-- +goose Down
ALTER TABLE recording_stats DROP COLUMN purged_at, DROP COLUMN deleted_at, DROP COLUMN hidden_at;
