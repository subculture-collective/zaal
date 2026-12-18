-- +goose Up
CREATE TABLE tags (
    slug text PRIMARY KEY,
    name text NOT NULL,
    parent text REFERENCES tags(slug) ON DELETE SET NULL,
    blocked boolean NOT NULL DEFAULT false,
    CHECK (slug <> parent)
);
CREATE TABLE clip_tags (
    clip_id text NOT NULL REFERENCES clips ON DELETE CASCADE,
    slug text NOT NULL REFERENCES tags(slug) ON DELETE CASCADE,
    PRIMARY KEY (clip_id, slug)
);
CREATE INDEX clip_tags_slug ON clip_tags(slug, clip_id);

-- +goose Down
DROP TABLE clip_tags;
DROP TABLE tags;
