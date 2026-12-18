-- +goose Up
CREATE TABLE suggestions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','planned','done','declined')),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestions_channel ON suggestions (channel_id, created_at DESC);
CREATE TABLE suggestion_votes (
    suggestion_id uuid NOT NULL REFERENCES suggestions ON DELETE CASCADE,
    voter_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (suggestion_id, voter_id)
);

-- +goose Down
DROP TABLE suggestion_votes;
DROP TABLE suggestions;
