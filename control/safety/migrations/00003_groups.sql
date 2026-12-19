-- +goose Up
CREATE TABLE safety_groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    name text,
    partner_id uuid REFERENCES users ON DELETE CASCADE,
    CHECK ((name IS NULL) = (partner_id IS NOT NULL)),
    CHECK (partner_id <> owner_id),
    CHECK (char_length(name) BETWEEN 1 AND 60)
);
CREATE INDEX safety_groups_owner ON safety_groups(owner_id);
CREATE INDEX safety_groups_partner ON safety_groups(partner_id);

-- A fresh invitation always gets a new period ID. Never reopen an ended period.
CREATE TABLE safety_memberships (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES safety_groups ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    invited_by uuid REFERENCES users ON DELETE SET NULL,
    invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '168 hours',
    joined_at timestamptz,
    is_admin boolean NOT NULL DEFAULT false,
    ended_at timestamptz,
    ended_by uuid REFERENCES users ON DELETE SET NULL,
    reason text,
    CHECK ((ended_at IS NULL) = (reason IS NULL)),
    CHECK (NOT is_admin OR joined_at IS NOT NULL)
);
CREATE UNIQUE INDEX safety_memberships_open ON safety_memberships(group_id,channel_id) WHERE ended_at IS NULL;
CREATE INDEX safety_memberships_channel ON safety_memberships(channel_id);
CREATE INDEX safety_memberships_group ON safety_memberships(group_id);
CREATE INDEX safety_memberships_inviter ON safety_memberships(invited_by) WHERE ended_at IS NULL;

-- Only the group owner can change an admin grant.
CREATE TABLE safety_admin_changes (
    membership_id uuid NOT NULL REFERENCES safety_memberships ON DELETE CASCADE,
    granted boolean NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Future shares must capture BOTH period IDs in the same group and match
-- both against this view on each read. A direct pair starts on acceptance.
CREATE VIEW safety_current_members AS
SELECT m.id, m.group_id, m.channel_id, m.joined_at, m.is_admin
FROM safety_memberships m
JOIN safety_groups g ON g.id=m.group_id
JOIN users u ON u.id=m.channel_id
WHERE m.ended_at IS NULL AND m.joined_at IS NOT NULL AND u.role IN ('streamer','admin')
AND (g.partner_id IS NULL OR EXISTS (
    SELECT FROM safety_memberships p WHERE p.group_id=g.id AND p.channel_id=g.partner_id
    AND p.joined_at IS NOT NULL AND p.ended_at IS NULL
));

-- Both the CLI and HTTP role changes update users. Serialize with group
-- operations, including acceptance of invitations issued by a departing admin.
-- +goose StatementBegin
CREATE FUNCTION safety_end_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM g.id FROM safety_groups g WHERE EXISTS (
        SELECT FROM safety_memberships m WHERE m.group_id=g.id
        AND m.channel_id=OLD.id AND m.ended_at IS NULL
    ) ORDER BY g.id FOR UPDATE;
    UPDATE safety_memberships m SET ended_at=clock_timestamp(),reason='approval lost'
    FROM safety_groups g WHERE g.id=m.group_id AND m.ended_at IS NULL
    AND (OLD.id IN (g.owner_id,g.partner_id,m.channel_id)
         OR (m.joined_at IS NULL AND m.invited_by=OLD.id));
    RETURN OLD;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER safety_approval_lost AFTER UPDATE OF role ON users FOR EACH ROW
WHEN (OLD.role IN ('streamer','admin') AND NEW.role NOT IN ('streamer','admin'))
EXECUTE FUNCTION safety_end_approval();
CREATE TRIGGER safety_account_deleted BEFORE DELETE ON users FOR EACH ROW
EXECUTE FUNCTION safety_end_approval();

-- +goose Down
DROP TRIGGER safety_account_deleted ON users;
DROP TRIGGER safety_approval_lost ON users;
DROP FUNCTION safety_end_approval();
DROP VIEW safety_current_members;
DROP TABLE safety_admin_changes, safety_memberships, safety_groups;
