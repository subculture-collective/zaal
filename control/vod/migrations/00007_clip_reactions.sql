-- +goose Up
CREATE TABLE clip_reactions (
    clip_id text NOT NULL REFERENCES clips ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('vote','favourite')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (clip_id, kind, user_id)
);
CREATE INDEX clip_reactions_viewer ON clip_reactions(user_id, kind, clip_id);

-- +goose Down
DROP TABLE clip_reactions;
