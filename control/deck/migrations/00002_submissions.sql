-- +goose Up
ALTER TABLE deck_items ADD COLUMN extracted_text text;
CREATE INDEX deck_unread ON deck_items (submitted_at, id)
    WHERE kind='link' AND status IN ('pending','approved');
ALTER TABLE deck_items ADD COLUMN rejected_at timestamptz;
CREATE INDEX deck_rejected ON deck_items (rejected_at) WHERE status = 'rejected';
-- A 500-character URL can expand past the btree entry limit when escaped.
CREATE INDEX deck_active_url ON deck_items USING hash (normalized_url)
    WHERE status IN ('pending', 'approved');

CREATE TABLE deck_submitters (
    item_id uuid REFERENCES deck_items ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    raw_message text NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (item_id, user_id)
);

-- Start the retention window at rejection, even for an old submission.
-- +goose StatementBegin
CREATE FUNCTION deck_rejection_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 'rejected' THEN
        NEW.rejected_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 'rejected' THEN
        NEW.rejected_at := now();
    END IF;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER stamp_deck_rejection BEFORE INSERT OR UPDATE OF status ON deck_items
    FOR EACH ROW EXECUTE FUNCTION deck_rejection_time();
UPDATE deck_items SET rejected_at=now() WHERE status='rejected';

-- +goose Down
DROP INDEX deck_unread;
ALTER TABLE deck_items DROP COLUMN extracted_text;
DROP TRIGGER stamp_deck_rejection ON deck_items;
DROP FUNCTION deck_rejection_time();
DROP TABLE deck_submitters;
DROP INDEX deck_active_url;
DROP INDEX deck_rejected;
ALTER TABLE deck_items DROP COLUMN rejected_at;
