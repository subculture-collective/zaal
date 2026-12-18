-- +goose Up
ALTER TABLE channel_ai
    ADD COLUMN monthly_budget bigint NOT NULL DEFAULT 0 CHECK (monthly_budget >= 0),
    ADD COLUMN monthly_calls bigint NOT NULL DEFAULT 0 CHECK (monthly_calls >= 0);

CREATE TABLE ai_usage (
    channel_id uuid REFERENCES users ON DELETE CASCADE,
    month date,
    calls bigint NOT NULL DEFAULT 0 CHECK (calls >= 0),
    input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
    PRIMARY KEY (channel_id, month)
);

-- Account deletion must not restore platform spending power.
CREATE TABLE ai_platform_usage (
    month date PRIMARY KEY,
    calls bigint NOT NULL DEFAULT 0 CHECK (calls >= 0),
    cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
    pending_since timestamptz
);

-- +goose Down
DROP TABLE ai_platform_usage, ai_usage;
ALTER TABLE channel_ai DROP COLUMN monthly_budget, DROP COLUMN monthly_calls;
