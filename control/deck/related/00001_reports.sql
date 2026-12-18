-- +goose Up
CREATE TABLE deck_reports (
    item_id uuid PRIMARY KEY REFERENCES deck_items ON DELETE CASCADE,
    hits jsonb NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX deck_reports_expiry ON deck_reports (expires_at);

-- One slot shared by every channel and controld process.
CREATE TABLE deck_search_gate (
    singleton boolean PRIMARY KEY CHECK (singleton),
    available_at timestamptz NOT NULL
);
INSERT INTO deck_search_gate VALUES (true, now());

-- +goose Down
DROP TABLE deck_reports, deck_search_gate;
