package pgtest

import (
	"context"
	"fmt"
	"log"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Template owns one temporary Postgres instance per test package.
type Template struct {
	pg   *DB
	id   atomic.Uint64
	init func() error
}

// NewTemplate runs migrations once on first use. Close the template pool
// before cloning so Postgres sees no active connections to the source.
func NewTemplate(migrations ...func(context.Context, *pgxpool.Pool) error) *Template {
	db := &Template{}
	db.init = sync.OnceValue(func() error {
		// Another process may claim the port between Close and Start.
		for attempt := 0; ; attempt++ {
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				return err
			}
			port := uint32(l.Addr().(*net.TCPAddr).Port)
			if err := l.Close(); err != nil {
				return err
			}
			db.pg, err = Start(port, "")
			if err == nil {
				break
			}
			if attempt >= 2 || !portInUse(err.Error()) {
				return err
			}
		}
		ctx := context.Background()
		admin, err := pgxpool.New(ctx, db.pg.URL)
		if err != nil {
			return err
		}
		defer admin.Close()
		if _, err := admin.Exec(ctx, "CREATE DATABASE fixture_template"); err != nil {
			return err
		}
		cfg := admin.Config()
		cfg.ConnConfig.Database = "fixture_template"
		pool, err := pgxpool.NewWithConfig(ctx, cfg)
		if err != nil {
			return err
		}
		defer pool.Close()
		for _, migrate := range migrations {
			if err := migrate(ctx, pool); err != nil {
				return err
			}
		}
		return nil
	})
	return db
}

// Run is called by TestMain to stop Postgres even when tests fail.
func (db *Template) Run(m *testing.M) {
	code := m.Run()
	if db.pg != nil {
		if err := db.pg.Stop(); err != nil {
			log.Print(err)
			code = 1
		}
	}
	os.Exit(code)
}

// Pool clones the migrated database and closes the pool at test cleanup.
func (db *Template) Pool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	if err := db.init(); err != nil {
		t.Fatal(err)
	}
	admin, err := pgxpool.New(t.Context(), db.pg.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	name := fmt.Sprintf("fixture_%d", db.id.Add(1))
	if _, err := admin.Exec(t.Context(), "CREATE DATABASE "+name+" TEMPLATE fixture_template"); err != nil {
		t.Fatal(err)
	}
	cfg := admin.Config()
	cfg.ConnConfig.Database = name
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func portInUse(message string) bool {
	return strings.Contains(message, "already listening on port") ||
		(strings.Contains(message, "could not bind IPv4 address") && strings.Contains(message, "Address already in use"))
}
