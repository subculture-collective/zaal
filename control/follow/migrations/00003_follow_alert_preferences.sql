-- +goose Up
-- Whether this account may be identified in a new-follower alert. The default
-- keeps the existing alert experience until a viewer chooses otherwise.
CREATE TABLE follow_alert_preferences (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    show_name boolean NOT NULL DEFAULT true
);

-- +goose Down
DROP TABLE follow_alert_preferences;
