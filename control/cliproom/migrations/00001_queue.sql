-- +goose Up
CREATE TABLE cliproom_items (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    url text NOT NULL,
    kind text NOT NULL,
    submitter uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    UNIQUE (channel_id, url)
);
CREATE TABLE cliproom_votes (
    item_id bigint NOT NULL REFERENCES cliproom_items ON DELETE CASCADE,
    viewer_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (item_id, viewer_id)
);
CREATE TABLE cliproom_last_submission (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    viewer_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    submitted_at timestamptz NOT NULL,
    PRIMARY KEY (channel_id, viewer_id)
);

-- +goose Down
DROP TABLE cliproom_last_submission, cliproom_votes, cliproom_items;
