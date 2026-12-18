-- +goose Up
CREATE TABLE safety_settings (
    channel_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    conditions text[] NOT NULL
);
CREATE TABLE safety_watching (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (channel_id,user_id)
);
-- No message text or timestamp in the first-message marker.
CREATE TABLE safety_seen (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (channel_id,user_id)
);
CREATE TABLE safety_messages (
    id text PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    sent_at timestamptz NOT NULL,
    body text NOT NULL,
    matched text[] NOT NULL,
    flag_id bigint
);
CREATE INDEX safety_recent ON safety_messages(channel_id,sent_at DESC);
CREATE INDEX safety_user ON safety_messages(channel_id,user_id,sent_at DESC);
CREATE INDEX safety_expiry ON safety_messages(sent_at) WHERE flag_id IS NULL;
CREATE TABLE safety_actions (
    message_id text REFERENCES safety_messages ON DELETE CASCADE,
    acted_at timestamptz NOT NULL,
    moderator text NOT NULL,
    action text NOT NULL
);
CREATE INDEX safety_followup ON safety_actions(message_id,acted_at);

-- The matching query runs on each message, even in a busy channel.
CREATE INDEX safety_open_reports ON reports ((chat->>'channel'),(chat->>'user_id'))
    WHERE status='open' AND target_type IN ('chat_user','chat_message');

-- +goose Down
DROP INDEX safety_open_reports;
DROP TABLE safety_actions, safety_messages, safety_seen, safety_watching, safety_settings;
