-- +goose Up
ALTER TABLE users ADD COLUMN mix_layers jsonb NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE users DROP COLUMN mix_layers;
