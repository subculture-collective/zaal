-- +goose Up
CREATE TABLE chatter_flags (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    author_id uuid REFERENCES users ON DELETE SET NULL,
    category text NOT NULL CHECK (category IN ('harassment','hate','spam','ban evasion','doxxing','other')),
    context text NOT NULL CHECK (char_length(context) <= 4000),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '2160 hours',
    withdrawn_at timestamptz
);
CREATE INDEX chatter_flags_room ON chatter_flags(channel_id,user_id);
CREATE INDEX chatter_flags_cleanup ON chatter_flags (COALESCE(withdrawn_at,expires_at));
CREATE TABLE chatter_flag_messages (
    flag_id bigint REFERENCES chatter_flags ON DELETE CASCADE,
    message_id text REFERENCES safety_messages ON DELETE CASCADE,
    PRIMARY KEY (flag_id,message_id)
);
CREATE INDEX chatter_evidence ON chatter_flag_messages(message_id);

CREATE TABLE safety_shares (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 100),
    record boolean NOT NULL,
    token_hash bytea UNIQUE NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX safety_shares_room ON safety_shares(channel_id);
CREATE INDEX safety_shares_expiry ON safety_shares(expires_at);
CREATE TABLE safety_share_messages (
    share_id bigint REFERENCES safety_shares ON DELETE CASCADE,
    message_id text REFERENCES safety_messages ON DELETE CASCADE,
    PRIMARY KEY (share_id,message_id)
);
CREATE INDEX shared_message ON safety_share_messages(message_id);
CREATE TABLE safety_share_flags (
    share_id bigint REFERENCES safety_shares ON DELETE CASCADE,
    flag_id bigint REFERENCES chatter_flags ON DELETE CASCADE,
    PRIMARY KEY (share_id,flag_id)
);
CREATE INDEX shared_flag ON safety_share_flags(flag_id);

-- +goose Down
DROP TABLE safety_share_flags, safety_share_messages, safety_shares, chatter_flag_messages, chatter_flags;
UPDATE safety_messages SET flag_id=NULL WHERE flag_id IS NOT NULL;
