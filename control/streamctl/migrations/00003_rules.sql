-- +goose Up
CREATE TABLE streamctl_rules (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    trigger text NOT NULL CHECK (trigger IN ('raid.in','follow','goal.reached','chat.minute','deck.now_playing','live')),
    threshold integer NOT NULL DEFAULT 0 CHECK (threshold >= 0),
    action text NOT NULL CHECK (action IN ('scene','show','hide','play','remove')),
    value text NOT NULL,
    enabled boolean NOT NULL DEFAULT true
);
CREATE INDEX streamctl_channel_rules ON streamctl_rules(channel_id, trigger);
CREATE TABLE streamctl_rule_firings (
    rule_id bigint REFERENCES streamctl_rules ON DELETE CASCADE,
    instance text NOT NULL,
    command_id bigint NOT NULL REFERENCES streamctl_commands ON DELETE CASCADE,
    PRIMARY KEY (rule_id, instance)
);
