-- +goose Up
ALTER TABLE channel_goals ADD COLUMN reached boolean NOT NULL DEFAULT false;
