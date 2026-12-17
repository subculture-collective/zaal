-- +goose Up
ALTER TABLE users ADD COLUMN presentation jsonb NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE users DROP COLUMN presentation;
