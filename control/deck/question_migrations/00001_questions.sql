-- +goose Up
CREATE TABLE deck_questions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    submitter_id uuid REFERENCES users ON DELETE SET NULL,
    body text NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','answered')),
    showing boolean NOT NULL DEFAULT false CHECK (NOT showing OR status='approved')
);
CREATE UNIQUE INDEX deck_question_on_air ON deck_questions (channel_id) WHERE showing;
CREATE INDEX deck_question_queue ON deck_questions (channel_id, submitted_at DESC) WHERE status <> 'answered';
CREATE INDEX deck_question_rate ON deck_questions (submitter_id, submitted_at DESC);

-- The foreign key clears the viewer ID. Remove their words and selection too.
-- +goose StatementBegin
CREATE FUNCTION forget_deck_question() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.body := 'deleted user';
    NEW.showing := false;
    NEW.status := 'answered';
    RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER forget_question BEFORE UPDATE OF submitter_id ON deck_questions
    FOR EACH ROW WHEN (NEW.submitter_id IS NULL) EXECUTE FUNCTION forget_deck_question();

-- +goose Down
DROP TABLE deck_questions;
DROP FUNCTION forget_deck_question();
