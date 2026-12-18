-- +goose Up
CREATE TABLE point_rewards (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
    cost integer NOT NULL CHECK (cost > 0),
    cooldown integer NOT NULL CHECK (cooldown >= 0),
    stock integer NOT NULL CHECK (stock >= 0),
    allow_text boolean NOT NULL,
    alert boolean NOT NULL,
    active boolean NOT NULL DEFAULT true
);
CREATE INDEX point_rewards_channel ON point_rewards(channel_id);
CREATE TABLE point_redemptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reward_id uuid NOT NULL REFERENCES point_rewards ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    request_id uuid NOT NULL,
    cost integer NOT NULL CHECK (cost > 0),
    note text NOT NULL CHECK (length(note) <= 300),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','fulfilled','refunded')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (reward_id,user_id,request_id)
);
CREATE INDEX point_redemptions_reward ON point_redemptions(reward_id,created_at);

-- +goose Down
DROP TABLE point_redemptions, point_rewards;
