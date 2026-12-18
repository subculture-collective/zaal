-- +goose Up
CREATE TABLE streamctl_media (
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    file text PRIMARY KEY,
    object_key text UNIQUE NOT NULL,
    label text NOT NULL,
    content_type text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX streamctl_library ON streamctl_media(channel_id, created_at DESC);

-- A cascade can run outside controld. Keep the key until the bucket confirms deletion.
CREATE TABLE streamctl_media_deletes (
    object_key text PRIMARY KEY,
    queued_at timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementBegin
CREATE FUNCTION queue_media_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO streamctl_media_deletes(object_key) VALUES (OLD.object_key);
    RETURN OLD;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER media_deleted AFTER DELETE ON streamctl_media
    FOR EACH ROW EXECUTE FUNCTION queue_media_delete();
