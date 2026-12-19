-- +goose Up
-- Older flags may have been renewed, so their original date is unknown.
ALTER TABLE chatter_flags ADD COLUMN created_at timestamptz,
    ADD COLUMN removal_reason text, ADD COLUMN removed_by uuid REFERENCES users ON DELETE SET NULL;
ALTER TABLE chatter_flags ALTER COLUMN created_at SET DEFAULT now();
CREATE INDEX chatter_flags_viewer ON chatter_flags(user_id) WHERE withdrawn_at IS NULL;

CREATE TABLE safety_publications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    flag_id bigint NOT NULL REFERENCES chatter_flags ON DELETE CASCADE,
    source_id uuid NOT NULL REFERENCES safety_memberships ON DELETE CASCADE,
    explanation text NOT NULL CHECK (char_length(explanation) BETWEEN 1 AND 1000),
    shared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revoked_at timestamptz
);
CREATE UNIQUE INDEX safety_one_share ON safety_publications(flag_id,source_id) WHERE revoked_at IS NULL;
CREATE INDEX safety_publication_flag ON safety_publications(flag_id);
CREATE TABLE safety_evidence (
    publication_id uuid REFERENCES safety_publications ON DELETE CASCADE,
    message_id text REFERENCES safety_messages ON DELETE CASCADE,
    PRIMARY KEY(publication_id,message_id)
);
CREATE TABLE safety_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    publication_id uuid NOT NULL REFERENCES safety_publications ON DELETE CASCADE,
    recipient_id uuid NOT NULL REFERENCES safety_memberships ON DELETE CASCADE,
    arrived_at timestamptz,
    UNIQUE(publication_id,recipient_id)
);
CREATE INDEX safety_recipient ON safety_deliveries(recipient_id);
CREATE TABLE chatter_flag_reviews (
    delivery_id uuid NOT NULL REFERENCES safety_deliveries ON DELETE CASCADE,
    decision text NOT NULL CHECK (decision IN ('watching','dismissed','banned')),
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX safety_last_review ON chatter_flag_reviews(delivery_id,decided_at DESC);
CREATE TABLE safety_misuse (
    delivery_id uuid PRIMARY KEY REFERENCES safety_deliveries ON DELETE CASCADE,
    reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
    reported_at timestamptz NOT NULL DEFAULT now()
);

-- Both ends must still be in the very same periods captured at publication.
CREATE VIEW safety_active_deliveries AS
SELECT d.id,d.arrived_at,p.id AS publication_id,p.shared_at,p.explanation,
       f.id AS flag_id,f.user_id,f.channel_id,f.category,f.created_at,f.expires_at,
       r.channel_id AS recipient
FROM safety_deliveries d JOIN safety_publications p ON p.id=d.publication_id
JOIN chatter_flags f ON f.id=p.flag_id
JOIN safety_current_members s ON s.id=p.source_id AND s.channel_id=f.channel_id
JOIN safety_current_members r ON r.id=d.recipient_id AND r.group_id=s.group_id
WHERE p.revoked_at IS NULL AND f.withdrawn_at IS NULL AND f.expires_at>now()
AND r.channel_id<>s.channel_id AND s.joined_at<=p.shared_at AND r.joined_at<=p.shared_at;
-- +goose Down
DROP VIEW safety_active_deliveries;
DROP INDEX chatter_flags_viewer;
DROP TABLE safety_misuse,chatter_flag_reviews,safety_deliveries,safety_evidence,safety_publications;
ALTER TABLE chatter_flags DROP COLUMN created_at,DROP COLUMN removal_reason,DROP COLUMN removed_by;
