-- +goose Up
-- One row per person: their saved desk layouts and which one is open, as the desk sends them.
-- The server checks the shape (layout.go) but not the panel names, because each panel issue adds
-- itself to the desk's catalogue and the web app drops names it no longer knows.
CREATE TABLE desk_layouts (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    doc jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE desk_layouts;
