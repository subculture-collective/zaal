-- +goose Up
-- How long a channel keeps its past broadcasts (#786). A streamer with no row, or 0 days, keeps
-- them until they delete them; the bucket's own rule still applies. `since` is when the limit
-- was chosen: nothing is deleted under it for a day after that.
CREATE TABLE recording_retention (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    days    int NOT NULL CHECK (days IN (0, 7, 14, 60)),
    since   timestamptz NOT NULL
);

-- +goose Down
DROP TABLE recording_retention;
