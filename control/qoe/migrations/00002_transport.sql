-- +goose Up
-- What carried the picture (webtransport, websocket or ll-hls), and on a transport event
-- what kept the player off a better one. NULL from players that do not report it.
ALTER TABLE qoe_events ADD COLUMN transport text, ADD COLUMN cause text;

-- +goose Down
ALTER TABLE qoe_events DROP COLUMN transport, DROP COLUMN cause;
