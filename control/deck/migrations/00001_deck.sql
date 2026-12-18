-- +goose Up
CREATE TABLE deck_settings (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    command text NOT NULL DEFAULT '!submit',
    followers_only boolean NOT NULL DEFAULT false,
    allow_duplicates boolean NOT NULL DEFAULT false,
    chapter_on_open boolean NOT NULL DEFAULT false,
    ai_enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE deck_helpers (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    can_triage boolean NOT NULL,
    can_set_now_playing boolean NOT NULL,
    can_curate boolean NOT NULL,
    PRIMARY KEY (channel_id, user_id),
    CHECK (channel_id <> user_id AND (can_triage OR can_set_now_playing OR can_curate))
);

CREATE TABLE deck_segments (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    id uuid DEFAULT gen_random_uuid(),
    name text NOT NULL,
    position integer NOT NULL DEFAULT 0,
    collapsed boolean NOT NULL DEFAULT false,
    PRIMARY KEY (channel_id, id)
);

CREATE TABLE deck_items (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','played')),
    kind text NOT NULL,
    url text NOT NULL,
    normalized_url text NOT NULL,
    title text, description text, thumbnail text, publisher text, author text,
    duration_seconds integer, published_at timestamptz, enrichment jsonb,
    submitter_id uuid REFERENCES users ON DELETE SET NULL,
    submitter_name text, raw_message text, moderator_notes text,
    trigger_warning text, prep_note text, title_override text,
    position integer NOT NULL DEFAULT 0,
    segment_id uuid,
    FOREIGN KEY (channel_id, segment_id) REFERENCES deck_segments ON DELETE SET NULL (segment_id),
    approver_id uuid REFERENCES users ON DELETE SET NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    approved_at timestamptz, played_at timestamptz, on_screen_at timestamptz
);
CREATE INDEX deck_items_queue ON deck_items (channel_id, status, position);

-- +goose Down
DROP TABLE deck_items, deck_segments, deck_helpers, deck_settings;
