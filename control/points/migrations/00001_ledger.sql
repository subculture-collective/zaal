-- +goose Up
CREATE TABLE point_settings (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    follow_bonus integer NOT NULL DEFAULT 300 CHECK (follow_bonus >= 0),
    first_chat integer NOT NULL DEFAULT 10 CHECK (first_chat >= 0),
    watch_award integer NOT NULL DEFAULT 10 CHECK (watch_award >= 0),
    hourly_cap integer NOT NULL DEFAULT 200 CHECK (hourly_cap >= 0)
);

-- Keep the same key across controld restarts until the directory sees the stream end.
CREATE TABLE point_streams (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    stream_id uuid NOT NULL DEFAULT gen_random_uuid()
);

CREATE TABLE point_ledger (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    entry_key text CHECK (entry_key <> ''),
    amount bigint NOT NULL,
    reason text NOT NULL CHECK (reason <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id, entry_key)
);

-- +goose StatementBegin
CREATE FUNCTION protect_point_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Allow deletion by an account's foreign-key cascade.
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'point entries are append-only';
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER immutable_points BEFORE UPDATE OR DELETE ON point_ledger
    FOR EACH ROW EXECUTE FUNCTION protect_point_ledger();

-- +goose Down
DROP TABLE point_ledger, point_streams, point_settings;
DROP FUNCTION protect_point_ledger();
