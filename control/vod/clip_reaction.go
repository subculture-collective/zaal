package vod

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

func (c *Clips) requireViewer(r *http.Request) (string, error) {
	id, err := c.viewer(r)
	if err == nil && id == "" {
		err = &httpError{http.StatusUnauthorized, "sign in first"}
	}
	return id, err
}

func respond(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(body)
}

type reactions struct {
	Votes     int  `json:"votes"`
	Voted     bool `json:"voted"`
	Favourite bool `json:"favourite"`
	SignedIn  bool `json:"signed_in"`
}

func (c *Clips) reactions(ctx context.Context, id, user string) (*reactions, error) {
	out := &reactions{SignedIn: user != ""}
	err := c.db.QueryRow(ctx, `SELECT count(*) FILTER (WHERE kind='vote'),
 count(*) FILTER (WHERE kind='vote' AND user_id=NULLIF($2,'')::uuid)>0,
 count(*) FILTER (WHERE kind='favourite' AND user_id=NULLIF($2,'')::uuid)>0
 FROM clip_reactions WHERE clip_id=$1`, id, user).Scan(&out.Votes, &out.Voted, &out.Favourite)
	return out, err
}

func (c *Clips) react(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, err := c.requireViewer(r)
		if err != nil {
			c.vod.fail(w, r, err)
			return
		}
		ctx, id := r.Context(), r.PathValue("id")
		// Lock the visible clip until the write completes so a concurrent hide or
		// deletion cannot slip between the visibility check and the insert.
		err = pgx.BeginFunc(ctx, c.db, func(tx pgx.Tx) error {
			var visible bool
			err := tx.QueryRow(ctx, `SELECT true FROM clips WHERE id=$1 AND hidden_at IS NULL AND gone_at IS NULL FOR SHARE`, id).Scan(&visible)
			if errors.Is(err, pgx.ErrNoRows) {
				return &httpError{http.StatusNotFound, "no such clip"}
			}
			if err != nil {
				return err
			}
			if r.Method == http.MethodPut {
				_, err = tx.Exec(ctx, "INSERT INTO clip_reactions (clip_id,user_id,kind) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", id, user, kind)
			} else {
				_, err = tx.Exec(ctx, "DELETE FROM clip_reactions WHERE clip_id=$1 AND user_id=$2 AND kind=$3", id, user, kind)
			}
			return err
		})
		if err != nil {
			c.vod.fail(w, r, err)
			return
		}
		state, err := c.reactions(ctx, id, user)
		if err != nil {
			c.vod.fail(w, r, err)
			return
		}
		respond(w, state)
	}
}
