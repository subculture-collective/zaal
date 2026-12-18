-- +goose Up
CREATE TABLE playlist_editors (
    playlist_id text NOT NULL REFERENCES playlists ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (playlist_id, user_id)
);
CREATE INDEX playlist_editors_user ON playlist_editors(user_id);

CREATE TABLE playlist_likes (
    playlist_id text NOT NULL REFERENCES playlists ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY (playlist_id, user_id)
);
CREATE INDEX playlist_likes_user ON playlist_likes(user_id);

-- +goose Down
DROP TABLE playlist_likes;
DROP TABLE playlist_editors;
