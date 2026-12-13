-- +goose Up
-- A report of a chat message or a chatter keeps what the browser saw when it was
-- made, because chat history expires after 24 hours: the channel, the sender's
-- account and name, and for a message its text and the time the chat service
-- received it. The column is null for every other kind of report. For a message
-- the target id is "<channel>/<message id>", for a chatter "<channel>/<account id>".
ALTER TABLE reports ADD COLUMN chat jsonb;

-- +goose Down
ALTER TABLE reports DROP COLUMN chat;
