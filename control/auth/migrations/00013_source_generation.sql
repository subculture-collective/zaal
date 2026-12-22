-- +goose Up
-- Counts how often the streamer replaced their OBS pairing. A source credential
-- carries the count it was made under and stops working once this passes it.
ALTER TABLE users ADD COLUMN source_generation integer NOT NULL DEFAULT 0;
