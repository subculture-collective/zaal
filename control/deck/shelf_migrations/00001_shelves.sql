-- +goose Up
CREATE TABLE deck_shelves (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    name text NOT NULL,
    share_hash bytea UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deck_shelves_channel ON deck_shelves (channel_id, created_at);

CREATE TABLE deck_shelf_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_id uuid NOT NULL REFERENCES deck_shelves ON DELETE CASCADE,
    position integer NOT NULL,
    UNIQUE (shelf_id, position),
    segment text NOT NULL,
    notes text NOT NULL,
    url text NOT NULL,
    normalized_url text NOT NULL,
    kind text NOT NULL DEFAULT 'link',
    title text, description text, extracted_text text, publisher text, author text,
    thumbnail text, published_at timestamptz, duration_seconds integer,
    submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deck_shelf_unread ON deck_shelf_items (submitted_at, id) WHERE kind='link';

-- +goose Down
DROP TABLE deck_shelf_items, deck_shelves;
