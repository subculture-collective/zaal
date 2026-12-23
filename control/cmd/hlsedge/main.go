// Command hlsedge serves LL-HLS to viewers who hold a token for the broadcast,
// from memory, and asks the origin for each file once (control/hlsedge).
//
//	hlsedge                      serve
//	hlsedge public-key KEY.jwk   print the public half of a signing key, for HLS_EDGE_KEYS
//	hlsedge sign -key KEY.jwk [-ttl 1h] BROADCAST   print a token, for checks by hand
//
// Configuration is read from the environment; see deploy/hlsedge/README.md.
package main

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/subculture-collective/zaal/control/hlsedge"
	"github.com/subculture-collective/zaal/control/internal/metrics"
	"github.com/subculture-collective/zaal/control/session"
)

func main() {
	log.SetFlags(0)
	err := errors.New("usage: hlsedge [public-key KEY.jwk | sign -key KEY.jwk [-ttl 1h] BROADCAST]")
	switch {
	case len(os.Args) == 1:
		err = serve()
	case len(os.Args) == 3 && os.Args[1] == "public-key":
		var key ed25519.PrivateKey
		if key, _, err = session.LoadKey(os.Args[2]); err == nil {
			fmt.Println(base64.RawURLEncoding.EncodeToString(key.Public().(ed25519.PublicKey)))
		}
	case os.Args[1] == "sign":
		err = sign(os.Args[2:])
	}
	if err != nil {
		log.Fatal(err)
	}
}

func sign(args []string) error {
	flags := flag.NewFlagSet("sign", flag.ExitOnError)
	path := flags.String("key", "", "the private signing key")
	ttl := flags.Duration("ttl", time.Hour, "how long the token lasts")
	_ = flags.Parse(args)
	if flags.NArg() != 1 || !session.ValidBroadcast(flags.Arg(0)) {
		return errors.New("name one broadcast, such as alice.hang")
	}
	key, _, err := session.LoadKey(*path)
	if err != nil {
		return err
	}
	fmt.Println(session.SignHLS(key, flags.Arg(0), time.Now().Add(*ttl)))
	return nil
}

func serve() error {
	cfg, err := config()
	if err != nil {
		return err
	}
	edge, err := hlsedge.New(cfg, prometheus.DefaultRegisterer)
	if err != nil {
		return err
	}
	server := &http.Server{
		Addr:              cmp.Or(os.Getenv("HLS_EDGE_LISTEN"), "127.0.0.1:4474"),
		Handler:           edge,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    16 << 10,
	}
	listen := server.ListenAndServe
	if cert, key := os.Getenv("HLS_EDGE_TLS_CERT"), os.Getenv("HLS_EDGE_TLS_KEY"); cert != "" || key != "" {
		pair := &certificate{cert: cert, key: key}
		if _, err := pair.get(nil); err != nil {
			return fmt.Errorf("HLS_EDGE_TLS_CERT: %w", err)
		}
		server.TLSConfig = &tls.Config{GetCertificate: pair.get}
		listen = func() error { return server.ListenAndServeTLS("", "") }
	}
	metrics.Serve(os.Getenv("METRICS_ADDR"))
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
		defer stop()
		<-ctx.Done()
		// Players ask again for what this cuts off.
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if server.Shutdown(ctx) != nil {
			_ = server.Close()
		}
	}()
	log.Printf("hlsedge: on %s, from %s", server.Addr, cfg.Origin.Redacted())
	if err := listen(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	<-stopped
	return nil
}

func config() (hlsedge.Config, error) {
	cfg := hlsedge.Config{HealthPath: os.Getenv("HLS_EDGE_HEALTH_PATH")}
	origin, err := url.Parse(cmp.Or(os.Getenv("HLS_EDGE_ORIGIN"), "http://127.0.0.1:4470"))
	if err != nil {
		return cfg, fmt.Errorf("HLS_EDGE_ORIGIN: %w", err)
	}
	cfg.Origin = origin
	for _, text := range strings.Fields(os.Getenv("HLS_EDGE_KEYS")) {
		key, err := session.ParseHLSKey(text)
		if err != nil {
			return cfg, fmt.Errorf("HLS_EDGE_KEYS: %w", err)
		}
		cfg.Keys = append(cfg.Keys, key)
	}
	if text := os.Getenv("HLS_EDGE_FORWARD_TOKENS"); text != "" {
		if cfg.ForwardTokens, err = strconv.ParseBool(text); err != nil {
			return cfg, fmt.Errorf("HLS_EDGE_FORWARD_TOKENS %q: need true or false", text)
		}
	}
	mib, err := strconv.ParseInt(cmp.Or(os.Getenv("HLS_EDGE_CACHE_MIB"), "256"), 10, 32)
	if err != nil {
		return cfg, fmt.Errorf("HLS_EDGE_CACHE_MIB: %w", err)
	}
	cfg.CacheBytes = mib << 20
	return cfg, nil
}

// certificate reads a certificate again when its file changes, so a renewal
// needs no restart. A pair that cannot be read leaves the last one in use.
type certificate struct {
	cert, key string

	mu      sync.Mutex
	loaded  *tls.Certificate
	changed time.Time
	checked time.Time
}

func (c *certificate) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.loaded != nil && time.Since(c.checked) < time.Minute {
		return c.loaded, nil
	}
	c.checked = time.Now()
	info, err := os.Stat(c.cert)
	if err == nil && (c.loaded == nil || !info.ModTime().Equal(c.changed)) {
		var pair tls.Certificate
		if pair, err = tls.LoadX509KeyPair(c.cert, c.key); err == nil {
			c.loaded, c.changed = &pair, info.ModTime()
		}
	}
	if c.loaded == nil {
		return nil, err
	}
	if err != nil {
		log.Printf("hlsedge: the renewed certificate: %v", err)
	}
	return c.loaded, nil
}
