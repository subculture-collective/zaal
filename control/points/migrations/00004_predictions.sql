-- +goose Up
CREATE TABLE point_predictions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    question text NOT NULL CHECK (length(question) BETWEEN 1 AND 120),
    outcomes text[] NOT NULL CHECK (cardinality(outcomes) BETWEEN 2 AND 10),
    stake_limit integer NOT NULL CHECK (stake_limit > 0),
    closes_at timestamptz NOT NULL,
    -- NULL until settlement, zero for a cancellation, otherwise a one-based outcome.
    result integer CHECK (result BETWEEN 0 AND cardinality(outcomes))
);
CREATE UNIQUE INDEX one_prediction ON point_predictions(channel_id) WHERE result IS NULL;
CREATE TABLE point_stakes (
    prediction_id uuid REFERENCES point_predictions ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    outcome integer NOT NULL CHECK (outcome BETWEEN 1 AND 10),
    amount integer NOT NULL CHECK (amount > 0),
    PRIMARY KEY (prediction_id,user_id)
);

-- +goose Down
DROP TABLE point_stakes, point_predictions;
