-- +goose Up
-- Who may clip a channel (#788). A streamer with no row lets everyone signed in clip.
CREATE TABLE clip_settings (
    user_id     uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    enabled     boolean NOT NULL DEFAULT true,
    who         text NOT NULL DEFAULT 'everyone' CHECK (who IN ('everyone', 'followers', 'moderators')),
    follow_days int NOT NULL DEFAULT 0 CHECK (follow_days BETWEEN 0 AND 3650)
);

-- +goose Down
DROP TABLE clip_settings;
