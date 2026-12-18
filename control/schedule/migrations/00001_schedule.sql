-- +goose Up
CREATE TABLE scheduled_streams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    starts_at timestamptz NOT NULL,
    announced boolean NOT NULL DEFAULT false,
    UNIQUE (channel_id, starts_at)
);
CREATE INDEX scheduled_streams_due ON scheduled_streams (starts_at) WHERE NOT announced;

CREATE TABLE schedule_reminders (
    follower_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    PRIMARY KEY (follower_id, channel_id),
    FOREIGN KEY (follower_id, channel_id) REFERENCES follows ON DELETE CASCADE
);

-- +goose Down
DROP TABLE schedule_reminders;
DROP TABLE scheduled_streams;
