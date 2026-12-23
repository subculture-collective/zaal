// Command relayhealth answers GET /health on a relay outside the homelab: 200 while the
// relay can serve viewers, else 503 with the reason. controld polls it
// (deploy/relay/README.md, "A relay on a remote server"). GET /usage tells controld, and
// nobody else, how busy the relay is.
//
// moq-relay's own /health answers 200 as long as the process runs, also with no way to the
// home relay and so nothing to play.
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
	"github.com/subculture-collective/zaal/control/session"
)

type relay struct {
	// host is the relay's public name, which its certificate has to be for.
	host string
	// home is the home relay's URL as the relay's configuration gives it.
	home string
	// originHealth is the health URL of the region's origin, for an edge.
	originHealth string

	// The relay's listeners on this machine.
	public, auth, internal string
	client                 *http.Client
	// relayKey is the file with the public key of the relay's tokens, which also signs
	// controld's for /usage.
	relayKey string

	mu      sync.Mutex
	checked time.Time
	last    error
}

func main() {
	var r relay
	flag.StringVar(&r.host, "host", "", "the relay's public host name")
	flag.StringVar(&r.home, "home", "", "the home relay's URL")
	flag.StringVar(&r.originHealth, "origin-health", "", "the health URL of the region's origin, on an edge")
	flag.StringVar(&r.public, "public", "127.0.0.1:443", "the relay's HTTPS listener")
	flag.StringVar(&r.auth, "auth", "127.0.0.1:4440", "the relay's auth server")
	flag.StringVar(&r.internal, "internal", "127.0.0.1:9101", "the relay's internal listener")
	flag.StringVar(&r.relayKey, "relay-key", "", "the public.jwk of the relay's tokens; without it there is no /usage")
	listen := flag.String("listen", ":8443", "address to serve on")
	cert := flag.String("cert", "", "certificate file")
	key := flag.String("key", "", "the certificate's key file")
	once := flag.Bool("once", false, "check once, print the result and exit with 1 if unhealthy")
	flag.Parse()
	r.client = r.newClient()

	if *once {
		if err := r.check(context.Background()); err != nil {
			fmt.Println(err)
			os.Exit(1)
		}
		fmt.Println("ok")
		return
	}
	mux := http.NewServeMux()
	mux.Handle("GET /health", &r)
	if r.relayKey != "" {
		mux.HandleFunc("GET /usage", r.usage)
	}
	server := &http.Server{
		Addr:         *listen,
		Handler:      mux,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 5 * time.Second,
		IdleTimeout:  30 * time.Second,
		TLSConfig: &tls.Config{
			// Read for every connection, so a renewed certificate needs no restart.
			GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
				pair, err := tls.LoadX509KeyPair(*cert, *key)
				return &pair, err
			},
		},
	}
	log.Fatal(server.ListenAndServeTLS("", ""))
}

// newClient dials this machine for the relay's own name, and checks its certificate as a
// viewer's browser would.
func (r *relay) newClient() *http.Client {
	var dialer net.Dialer
	return &http.Client{
		// controld gives a check 3 s.
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				if address == net.JoinHostPort(r.host, "443") {
					address = r.public
				}
				return dialer.DialContext(ctx, network, address)
			},
		},
	}
}

func (r *relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	// Anyone can ask, so a result serves everyone for a second.
	r.mu.Lock()
	defer r.mu.Unlock()
	if time.Since(r.checked) > time.Second {
		// Not the request's context: the next one gets the result too.
		r.last = r.check(context.WithoutCancel(req.Context()))
		r.checked = time.Now()
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.last != nil {
		http.Error(w, r.last.Error(), http.StatusServiceUnavailable)
		return
	}
	fmt.Fprintln(w, "ok")
}

// usage passes on the few of the relay's metrics that say how busy it is, to whoever has
// controld's token for this relay. The relay's internal listener stays on this machine, and
// the internet learns nothing: how full we are tells an attacker how much is left to fill.
func (r *relay) usage(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	key, err := session.LoadPublicKey(r.relayKey)
	if err != nil {
		http.Error(w, reason("no key to check the token with", err).Error(), http.StatusServiceUnavailable)
		return
	}
	token, _ := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
	if err := session.VerifyUsage(key, token, r.host, time.Now()); err != nil {
		http.Error(w, "need controld's token for this relay", http.StatusUnauthorized)
		return
	}
	var out bytes.Buffer
	err = r.fetch(req.Context(), "http://"+r.internal+"/metrics", func(metrics io.Reader) error {
		return delivery.CopyUsage(&out, metrics)
	})
	if err != nil {
		http.Error(w, reason("the relay does not say how busy it is", err).Error(), http.StatusBadGateway)
		return
	}
	_, _ = out.WriteTo(w)
}

// check returns why the relay cannot serve viewers, or nil.
func (r *relay) check(ctx context.Context) error {
	// Its public listener, with a certificate browsers accept.
	if err := r.get(ctx, "https://"+r.host+"/health", nil); err != nil {
		return reason("the relay does not answer", err)
	}
	// Without the auth server it refuses every viewer.
	auth, err := net.DialTimeout("tcp", r.auth, time.Second)
	if err != nil {
		return reason("the auth server does not answer", err)
	}
	auth.Close()

	var links struct {
		Nodes []struct {
			Node        string            `json:"node"`
			Connections []json.RawMessage `json:"connections"`
		} `json:"nodes"`
	}
	if err := r.get(ctx, "http://"+r.internal+"/nodes", &links); err != nil {
		return reason("the relay does not list its links", err)
	}
	var up []string
	for _, node := range links.Nodes {
		if len(node.Connections) > 0 {
			up = append(up, node.Node)
		}
	}
	if slices.Contains(up, r.home) {
		return nil
	}
	if len(up) == 0 || r.originHealth == "" {
		return errors.New("no link to the home relay")
	}
	// Linked to the region's origin only, which may itself have lost home.
	if err := r.get(ctx, r.originHealth, nil); err != nil {
		return reason("no link to the home relay, and the region's origin is unhealthy", err)
	}
	return nil
}

// reason keeps the detail, which can name addresses, in the journal.
func reason(what string, err error) error {
	log.Printf("%s: %v", what, err)
	return errors.New(what)
}

// get fails unless url answers 200, and decodes the answer into into unless that is nil.
func (r *relay) get(ctx context.Context, url string, into any) error {
	return r.fetch(ctx, url, func(body io.Reader) error {
		if into == nil {
			return nil
		}
		return json.NewDecoder(body).Decode(into)
	})
}

// fetch fails unless url answers 200, and gives the answer to read.
func (r *relay) fetch(ctx context.Context, url string, read func(io.Reader) error) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := r.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %s", url, res.Status)
	}
	return read(res.Body)
}
