-- +goose Up
CREATE TABLE giveaways (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    prize text NOT NULL,
    keyword text NOT NULL,
    winners integer NOT NULL CHECK (winners BETWEEN 1 AND 50),
    days integer NOT NULL CHECK (days >= 0),
    minutes integer NOT NULL CHECK (minutes >= 0),
    cost integer NOT NULL CHECK (cost >= 0),
    starts_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ends_at timestamptz NOT NULL,
    rounds integer NOT NULL DEFAULT 0
);
CREATE INDEX giveaway_history ON giveaways(channel_id, ends_at DESC);
CREATE UNIQUE INDEX giveaway_open ON giveaways(channel_id) WHERE rounds=0;
CREATE INDEX giveaway_due ON giveaways(ends_at) WHERE rounds=0;

CREATE TABLE giveaway_entries (
    giveaway_id uuid REFERENCES giveaways ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (giveaway_id, user_id)
);
CREATE TABLE giveaway_draws (
    giveaway_id uuid REFERENCES giveaways ON DELETE CASCADE,
    round integer NOT NULL,
    drawn_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    seed bytea NOT NULL,
    next_place integer NOT NULL DEFAULT 1,
    retry_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (giveaway_id, round)
);
CREATE INDEX giveaway_pending ON giveaway_draws(retry_at) WHERE next_place > 0;
CREATE TABLE giveaway_winners (
    giveaway_id uuid NOT NULL,
    round integer NOT NULL,
    place integer NOT NULL,
    user_id uuid REFERENCES users ON DELETE SET NULL,
    FOREIGN KEY (giveaway_id, round) REFERENCES giveaway_draws ON DELETE CASCADE,
    PRIMARY KEY (giveaway_id, round, place),
    UNIQUE (giveaway_id, user_id)
);

-- The points counter is a remainder. Save elapsed time when it rolls over
-- or a new stream resets it, even if awards are disabled or capped.
CREATE TABLE giveaway_watch (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    elapsed_ms bigint NOT NULL,
    PRIMARY KEY (channel_id, user_id)
);
INSERT INTO giveaway_watch
SELECT channel_id,user_id,count(*) * 300000 FROM point_ledger
WHERE reason='watch' GROUP BY channel_id,user_id;

-- +goose StatementBegin
CREATE FUNCTION giveaway_watch_rollover() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO giveaway_watch VALUES (NEW.channel_id, NEW.user_id, OLD.watched_ms - NEW.watched_ms)
    ON CONFLICT (channel_id,user_id) DO UPDATE
    SET elapsed_ms = giveaway_watch.elapsed_ms + excluded.elapsed_ms;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER giveaway_watch_rollover AFTER UPDATE OF watched_ms ON point_watch
FOR EACH ROW WHEN (OLD.watched_ms > NEW.watched_ms)
EXECUTE FUNCTION giveaway_watch_rollover();

-- +goose Down
DROP TRIGGER giveaway_watch_rollover ON point_watch;
DROP FUNCTION giveaway_watch_rollover();
DROP TABLE giveaway_watch, giveaway_winners, giveaway_draws, giveaway_entries, giveaways;
