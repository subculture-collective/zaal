-- +goose Up
-- On a transport event, the relay the player is on. On a relay event, the relay it left and
-- the one that took over, NULL when none did. The cause column says how the first was lost.
ALTER TABLE qoe_events ADD COLUMN relay text, ADD COLUMN relay_from text;

-- +goose Down
ALTER TABLE qoe_events DROP COLUMN relay, DROP COLUMN relay_from;
