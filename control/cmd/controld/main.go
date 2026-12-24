// Command controld runs the control plane's API for accounts and the directory
// of live channels, and on a second address the internal API that the ingest
// gateway calls.
//
//	controld                    serve
//	controld set-role EMAIL ROLE  give an account a role, such as the first admin
//	controld disable-two-factor EMAIL  turn off two-factor for an account that lost its codes
//	controld qoe-report [-since 1h] [-every 10m] ...  print what players measured
//
// Configuration is read from the environment; see control/README.md.
package main

import (
	"cmp"
	"context"
	"encoding/hex"
	"fmt"
	"log"
	"maps"
	"net/http"
	"os"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/deck"
	"github.com/subculture-collective/zaal/control/deck/ai"
	"github.com/subculture-collective/zaal/control/deck/extract"
	"github.com/subculture-collective/zaal/control/internal/address"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/ipban"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/card"
	"github.com/subculture-collective/zaal/control/channel"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/chatgateway"
	"github.com/subculture-collective/zaal/control/cliproom"
	"github.com/subculture-collective/zaal/control/delivery"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/emote"
	"github.com/subculture-collective/zaal/control/evasion"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/giveaway"
	"github.com/subculture-collective/zaal/control/golive"
	"github.com/subculture-collective/zaal/control/history"
	"github.com/subculture-collective/zaal/control/ingest"
	"github.com/subculture-collective/zaal/control/internal/metrics"
	"github.com/subculture-collective/zaal/control/internal/s3"
	"github.com/subculture-collective/zaal/control/layout"
	"github.com/subculture-collective/zaal/control/levels"
	"github.com/subculture-collective/zaal/control/livestats"
	"github.com/subculture-collective/zaal/control/points"
	"github.com/subculture-collective/zaal/control/polls"
	"github.com/subculture-collective/zaal/control/preview"
	"github.com/subculture-collective/zaal/control/qoe"
	"github.com/subculture-collective/zaal/control/raid"
	"github.com/subculture-collective/zaal/control/report"
	"github.com/subculture-collective/zaal/control/reputation"
	"github.com/subculture-collective/zaal/control/safety"
	"github.com/subculture-collective/zaal/control/schedule"
	"github.com/subculture-collective/zaal/control/session"
	"github.com/subculture-collective/zaal/control/still"
	"github.com/subculture-collective/zaal/control/streamctl"
	"github.com/subculture-collective/zaal/control/suggestion"
	"github.com/subculture-collective/zaal/control/vod"
)

func main() {
	ctx := context.Background()
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		log.Fatal("set DATABASE_URL")
	}
	db, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer db.Close()
	migrateCtx, cancel := context.WithTimeout(ctx, time.Minute)
	// Postgres may still be starting, as in a fresh deployment.
	for db.Ping(migrateCtx) != nil && migrateCtx.Err() == nil {
		time.Sleep(time.Second)
	}
	err = auth.Migrate(migrateCtx, db)
	if err == nil {
		err = address.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = events.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = evasion.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = ipban.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = intake.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = cliproom.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = qoe.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = vod.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = points.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = levels.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = polls.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = giveaway.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = emote.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = streamctl.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = channel.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = report.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = safety.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = reputation.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = deck.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = suggestion.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = follow.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = raid.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = schedule.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = history.Migrate(migrateCtx, db)
	}
	if err == nil {
		err = layout.Migrate(migrateCtx, db)
	}
	cancel()
	if err != nil {
		log.Fatal(err)
	}

	if len(os.Args) > 1 {
		switch {
		case len(os.Args) == 3 && os.Args[1] == "lift-ip-ban":
			err = ipban.Revoke(ctx, db, os.Args[2], "operator")
		case len(os.Args) == 4 && os.Args[1] == "set-role":
			err = auth.SetRole(ctx, db, os.Args[2], auth.Role(os.Args[3]))
		case len(os.Args) == 3 && os.Args[1] == "disable-two-factor":
			err = auth.DisableTwoFactor(ctx, db, os.Args[2])
		case os.Args[1] == "qoe-report":
			err = qoeReport(ctx, db, os.Args[2:])
		default:
			log.Fatal("usage: controld [lift-ip-ban ID | set-role EMAIL ROLE | disable-two-factor EMAIL | qoe-report -h]")
		}
		if err != nil {
			log.Fatal(err)
		}
		return
	}

	cfg, err := config()
	if err != nil {
		log.Fatal(err)
	}
	cfg.Addresses, err = address.FromEnv()
	if err != nil {
		if enabled, _ := ipban.Enabled(); enabled {
			log.Fatal("IP bans require verified addresses")
		}
		log.Printf("address verification disabled: %v", err)
	}
	if err := evasion.Prune(ctx, db); err != nil {
		log.Print("evasion decision cleanup failed")
	}
	cfg.IPBans, err = ipban.FromEnv(cfg.Addresses)
	if err != nil {
		log.Fatal(err)
	}
	if err := ipban.Prune(ctx, db); err != nil {
		log.Print("temporary ban cleanup failed")
	}
	if err := address.Prune(ctx, db); err != nil {
		log.Print("address observation cleanup failed")
	}
	service, err := auth.New(db, cfg)
	if err != nil {
		log.Fatal(err)
	}
	retention, err := qoeRetention()
	if err != nil {
		log.Fatal(err)
	}
	qoeStore := qoe.NewDB(db)
	recordings, err := vodHandler(service.ClientIP)
	if err != nil {
		log.Fatal(err)
	}
	recordings.WithStats(db).WithUsers(service.SessionUser).WithWarnings(cfg.Mailer, cfg.PublicURL)
	if id := os.Getenv("YOUTUBE_CLIENT_ID"); id != "" {
		if err := recordings.WithYouTube(id, os.Getenv("YOUTUBE_CLIENT_SECRET"), cfg.PublicURL, cfg.TwoFactorKey); err != nil {
			log.Fatalf("YOUTUBE_CLIENT_ID: %v", err)
		}
		go recordings.RunUploads(ctx)
	}
	go recordings.RunChapters(ctx)
	go recordings.RunRetention(ctx)
	clips := vod.NewClips(recordings, db, func(r *http.Request) (string, error) {
		u, err := service.SessionUser(r)
		if u == nil {
			return "", err
		}
		return u.ID, nil
	})
	go func() {
		for range time.Tick(time.Hour) {
			if err := evasion.Prune(ctx, db); err != nil {
				log.Print("evasion decision cleanup failed")
			}
			if err := ipban.Prune(ctx, db); err != nil {
				log.Print("temporary ban cleanup failed")
			}
			if err := address.Prune(ctx, db); err != nil {
				log.Print("address observation cleanup failed")
			}
			if err := events.Prune(ctx, db); err != nil {
				log.Printf("channel event history: prune: %v", err)
			}
			if err := deck.Prune(ctx, db); err != nil {
				log.Printf("deck prune: %v", err)
			}
			if err := reputation.Prune(ctx, db); err != nil {
				log.Printf("reputation prune: %v", err)
			}
			if err := safety.Prune(ctx, db); err != nil {
				log.Printf("watch log prune: %v", err)
			}
			if err := giveaway.Prune(ctx, db); err != nil {
				log.Printf("giveaway: prune: %v", err)
			}
			if err := intake.Prune(ctx, db); err != nil {
				log.Printf("chat intake: prune: %v", err)
			}
			if err := service.PruneExpired(ctx); err != nil {
				log.Print(err)
			}
			if _, err := qoeStore.Prune(ctx, time.Now().Add(-retention)); err != nil {
				log.Printf("qoe: prune: %v", err)
			}
			if err := clips.Sweep(ctx, 1000); err != nil {
				log.Printf("vod: sweep clips: %v", err)
			}
		}
	}()
	metrics.Serve(os.Getenv("METRICS_ADDR"))

	stills, err := still.New(cmp.Or(os.Getenv("STILL_HLS_URL"), "http://127.0.0.1:4470/{broadcast}/index.m3u8"))
	if err != nil {
		log.Fatal(err)
	}
	// Its own variable: this URL may hold a token for every channel, which must
	// never be the relay URL that viewers are given.
	announced, err := directory.NewRelay(cmp.Or(os.Getenv("DIRECTORY_RELAY_URL"), "http://127.0.0.1:4480"))
	if err != nil {
		log.Fatalf("DIRECTORY_RELAY_URL: %v", err)
	}
	live, err := newDirectory(service, db, stills, announced)
	if err != nil {
		log.Fatal(err)
	}
	sessions, err := sessionHandler(cfg.TrustProxy)
	if err != nil {
		log.Fatal(err)
	}
	if sessions.Broker != nil {
		go sessions.Broker.Run(ctx)
	}
	images, err := imageStore()
	if err != nil {
		log.Fatal(err)
	}
	var broker jetstream.JetStream
	var chatConn *nats.Conn
	var notifyRoom func(string, string)
	extractor, err := extract.New(db, cfg.PublicURL, os.Getenv("YOUTUBE_API_KEY"))
	if err != nil {
		log.Fatal(err)
	}
	decks := deck.New(db, service.SessionUser)
	if endpoint := os.Getenv("DECK_SEARXNG_URL"); endpoint != "" {
		decks.Search, err = deck.NewSearXNG(endpoint)
		if err != nil {
			log.Print("deck related search configuration unavailable")
		}
	}
	reports := report.New(db, service.SessionUser)
	commands := streamctl.Handler{DB: db, User: service.SessionUser, Store: images}
	go commands.CleanMedia(ctx)
	var audit func(context.Context, chat.Action) error
	if len(cfg.ChatTokenSecret) > 0 {
		nc, err := nats.Connect(cmp.Or(os.Getenv("NATS_URL"), "nats://127.0.0.1:4486"), nats.RetryOnFailedConnect(true), nats.MaxReconnects(-1))
		if err != nil {
			log.Fatal("invalid channel event broker configuration")
		}
		defer nc.Close()
		notifyRoom = chat.NotifyRoom(nc)
		js, err := jetstream.New(nc)
		if err != nil {
			log.Fatal(err)
		}
		chatConn = nc
		broker = js
		handlers := intake.Handlers{
			"predict": points.PredictCommand,
			"points":  points.Command(nc),
			"clip":    cliproom.Command(nc, cfg.PublicURL),
		}
		handlers["giveaway"] = giveaway.Command(nc)
		handlers["room"] = cliproom.RoomCommand(nc)
		go cliproom.RunModeration(ctx, db, js)
		live.Publish = points.TrackStreams(db, events.New(nc, events.Record(db)))
		decks.Publish = live.Publish
		decks.TokenSecret = cfg.ChatTokenSecret
		decks.Announce = func(ctx context.Context, msg intake.BotReply) error { return intake.Announce(ctx, nc, msg) }
		handlers["video"] = decks.Video
		handlers["deck"] = decks.Submit
		go handlers.Run(ctx, db, js)
		go points.RunChat(ctx, db, nc, live.Live)
		go events.RunAppeals(ctx, db, nc)
		commands.Publish = live.Publish
		if err := commands.Subscribe(ctx, nc); err != nil {
			log.Fatal(err)
		}
		audit = chat.AuditWriter(js)
		recordings.ReplayCount = chat.ReplayCount(nc)
		decks.Audit = audit
		commands.Audit = audit
		reports.RecordChat = chat.ReportRecorder(nc)
	}
	streamHistory := history.New(db, live.Live)
	streamHistory.Recording, streamHistory.Messages = recordings.LiveRecording, recordings.ReplayCount
	streamHistory.Arrivals = live.TakeArrivals
	go streamHistory.Run(ctx)
	// ingestd's own counters, on its loopback metrics listener.
	meter := ingest.NewMeter(os.Getenv("INGEST_METRICS_URL"))
	go meter.Run(ctx)
	go giveaway.Run(ctx, db, chatConn)
	go stills.Run(ctx, live)
	go decks.RunMetadata(ctx, extractor)
	provider, err := ai.FromEnv()
	if err != nil || (provider != nil && !decks.ConfigureBudget()) {
		log.Print("deck AI configuration unavailable")
	}
	go decks.RunEnrichment(ctx, provider)
	public, internalMux := listeners(service, db, live, stills, sessions, qoe.New(service.ClientIP, qoeStore), recordings, clips, images, reports, audit)
	streamHistory.Routes(public, service.SessionUser)
	history.Routes(public, db, service.SessionUser, retention)
	reputation.Routes(public, db, service.SessionUser, os.Getenv("REPUTATION_ENABLED") == "true", func(ctx context.Context, id string, since time.Time) ([]chat.ActiveBan, error) {
		return chat.ActiveBans(ctx, broker, id, since)
	})
	evasion.Routes(public, db, broker, service.SessionUser, cfg.Addresses.Recording() && os.Getenv("EVASION_REVIEW") == "true")
	if remote, err := chatGateways(db, service, cfg.IPBans != nil); err != nil {
		log.Fatal(err)
	} else {
		remote.Routes(public)
		go remote.Run(ctx)
	}
	if cfg.IPBans != nil {
		gateway, err := cfg.IPBans.Gateway(os.Getenv("IP_BAN_GATEWAY"))
		if err != nil {
			log.Fatal(err)
		}
		public.Handle("GET /connection/websocket", gateway)
		cfg.IPBans.SendCheck(internalMux, db)
	}
	if broker != nil {
		points.WatchRoute(public, db, service.SessionUser, live.Live, func(ctx context.Context, broadcast, user string) (bool, error) {
			return chat.CanEarn(ctx, broker, broadcast, user)
		})
	}
	points.Moderation{DB: db, User: service.SessionUser, Audit: audit}.Routes(public)
	levels.Routes(public, db, service.SessionUser, notifyRoom)
	polls.Handler{DB: db, User: service.SessionUser, Notify: notifyRoom, Publish: live.Publish, Audit: audit}.Routes(public)
	giveaway.Handler{DB: db, User: service.SessionUser, Broker: broker, Notify: notifyRoom, Audit: audit}.Routes(public)
	if err := decks.ConfigureNotes(recordings, cfg.PublicURL, os.Getenv("DECK_DISCORD_KEY_FILE")); err != nil {
		log.Fatal(err)
	}
	decks.Routes(public)
	commands.Routes(public)
	livestats.Handler{DB: db, User: service.SessionUser, Live: live.Live, Bitrate: meter.Bitrate}.Routes(public)
	golive.New(golive.Config{
		User: service.SessionUser,
		Slotted: func(broadcast string) bool {
			_, ok := cfg.Ingest.Slots[broadcast]
			return ok
		},
		Announced: announced.Announced,
		Signer:    sessions.Signer,
		RelayURL:  sessions.Config.RelayURL,
		TTL:       sessions.Config.TTL,
	}).Routes(public)
	vod.Markers{DB: db, User: service.SessionUser, Since: liveSince(live.Live)}.Routes(public)
	reader, err := extract.New(db, cfg.PublicURL, "")
	if err != nil {
		log.Fatal(err)
	}
	cards := cliproom.NewCards(ctx, reader, recordings.Duration)
	cliproom.Routes(public, db, service.SessionUser, cards, live.Publish, audit)
	public.HandleFunc("GET /api/channel/cliproom/source", service.SourceHandler(cliproom.Source(db, cards)))
	public.HandleFunc("GET /api/channel/deck/source", service.SourceHandler(decks.Source))
	suggestion.Routes(public, db, service.SessionUser, audit)
	if entry := os.Getenv("WEB_ENTRY"); entry != "" {
		card.New(card.Config{
			DB: db, Entry: entry, PublicURL: cfg.PublicURL, Live: live.Live,
			Recording: recordings.Public, Clip: clips.Public,
		}).Routes(public)
	}
	if sessions.Broker != nil && sessions.Broker.Vendors() {
		// Asks the relay each time: the directory's list is up to a second old, and
		// a stream must reach another vendor's relay within two.
		internalMux.Handle("POST /internal/delivery", sessions.Broker.Sync(func(ctx context.Context) ([]string, error) {
			paths, err := announced.Announced(ctx)
			if err != nil {
				return nil, err
			}
			names, err := service.ChannelNames(ctx, paths)
			return slices.Sorted(maps.Keys(names)), err
		}))
	}
	internalAddr := cmp.Or(os.Getenv("INTERNAL_ADDR"), "127.0.0.1:4485")
	internal := &http.Server{Addr: internalAddr, Handler: internalMux, ReadHeaderTimeout: 5 * time.Second}
	go func() { log.Fatal(internal.ListenAndServe()) }()

	addr := cmp.Or(os.Getenv("CONTROL_ADDR"), "127.0.0.1:4484")
	server := &http.Server{Addr: addr, Handler: public, ReadHeaderTimeout: 5 * time.Second}
	log.Printf("control plane on %s for %s; internal API on %s", addr, cfg.PublicURL, internalAddr)
	log.Fatal(server.ListenAndServe())
}

// liveSince reads from the directory when a stream that is live began.
func liveSince(live func(context.Context) ([]directory.Channel, error)) func(context.Context, string) (time.Time, bool, error) {
	return func(ctx context.Context, broadcast string) (time.Time, bool, error) {
		channels, err := live(ctx)
		for _, c := range channels {
			if c.Broadcast == broadcast {
				return c.StartedAt, true, nil
			}
		}
		return time.Time{}, false, err
	}
}

func listeners(service *auth.Service, db *pgxpool.Pool, live *directory.Directory,
	stills http.Handler, sessions *session.Handler, collector *qoe.Collector, recordings *vod.Handler,
	clips *vod.Clips, images emote.Store, reports *report.Handler, audit func(context.Context, chat.Action) error) (public, internalMux *http.ServeMux) {
	channels := live.Handler()
	public = http.NewServeMux()
	public.Handle("/api/stills", stills)
	public.Handle("/api/stills/", stills)
	public.Handle("/", service.Handler())
	public.Handle("/api/directory", channels)
	public.Handle("/api/directory/", channels)
	public.Handle("GET /api/categories", channels)
	public.Handle("GET /api/search", channels)
	public.Handle("GET /api/session", sessions)
	events.Routes(public, db, service.SessionUser)
	events.TestAlertRoutes(public, service.SessionUser, live.Publish)
	public.Handle("POST /api/qoe", collector)
	recordings.Routes(public)
	public.HandleFunc("GET /api/vods/{broadcast}/{recording}/summary", recordings.Summary(service.SessionUser))
	clips.Publish = live.Publish
	clips.Routes(public)
	points.Routes(public, db, service.SessionUser)
	points.PredictionRoutes(public, db, service.SessionUser)
	points.RewardRoutes(public, db, service.SessionUser, live.Publish)
	emotes := emote.New(db, images, service.SessionUser)
	emotes.Routes(public)
	info := channel.New(db, images, service.SessionUser)
	info.Publish = live.Publish
	info.Audit = audit
	info.Lookup = clips.Featured
	info.Routes(public)
	public.HandleFunc("GET /api/channel/alerts/source", service.SourceHandler(info.AlertsSource))
	reports.Routes(public)
	safety.Routes(public, db, service.SessionUser)
	follows := follow.New(db, service.SessionUser, live.Live)
	follows.Publish = live.Publish
	follows.Routes(public)
	raid.New(db, service.SessionUser, live.Live, live.Publish).Routes(public)
	preview.New(service.SessionUser).Routes(public)
	layout.Routes(public, db, service.SessionUser)

	internalMux = http.NewServeMux()
	internalMux.Handle("/", service.InternalHandler())
	internalMux.HandleFunc("GET /internal/deck/{channel}/command", deck.CommandSettings(db))
	internalMux.HandleFunc("POST /internal/safety", safety.Internal(db))
	follows.InternalRoutes(internalMux)
	schedule.Routes(public, internalMux, db, service.SessionUser)
	emotes.InternalRoutes(internalMux)
	return public, internalMux
}

// newDirectory serves the live channels the relay announces and their viewers.
func newDirectory(service *auth.Service, db *pgxpool.Pool, stills *still.Worker, relay *directory.Relay) (*directory.Directory, error) {
	cfg := directory.Config{
		Owner: func(ctx context.Context, name string) (string, error) {
			var id string
			err := db.QueryRow(ctx, "SELECT id FROM users WHERE name=$1 AND role IN ('streamer','admin')", name).Scan(&id)
			return id, err
		},
		Still:        stills.URL,
		Announced:    relay.Announced,
		ChannelNames: service.ChannelNames,
		Streams: func(ctx context.Context, broadcasts []string) (map[string]channel.Stream, error) {
			return channel.Streams(ctx, db, broadcasts)
		},
		ClientIP: service.ClientIP,
		DB:       db,
	}
	if every := os.Getenv("VIEWER_HEARTBEAT"); every != "" {
		d, err := time.ParseDuration(every)
		if err != nil || d < time.Second {
			return nil, fmt.Errorf("VIEWER_HEARTBEAT %q: need a duration of 1s or more", every)
		}
		cfg.Heartbeat = d
	}
	return directory.New(cfg), nil
}

// sessionHandler serves viewers' relay tokens. Without RELAY_SIGNING_KEY it
// answers 503, for a relay that needs no tokens. DELIVERY_CONFIG lists several
// relays to pick from in place of RELAY_URL, and CDNs in place of HLS_URL.
func sessionHandler(trustProxy bool) (*session.Handler, error) {
	h := &session.Handler{TrustProxy: trustProxy, Config: session.Config{
		RelayURL: cmp.Or(os.Getenv("RELAY_URL"), "http://127.0.0.1:4480"),
		TTL:      5 * time.Minute,
		HLS:      session.HLSLinks{Template: os.Getenv("HLS_URL"), TTL: session.DefaultHLSTTL},
	}}
	if ttl := os.Getenv("RELAY_TOKEN_TTL"); ttl != "" {
		d, err := time.ParseDuration(ttl)
		if err != nil || d <= 0 || d > session.MaxTTL {
			return nil, fmt.Errorf("RELAY_TOKEN_TTL %q: need a duration up to %v", ttl, session.MaxTTL)
		}
		h.Config.TTL = d
	}
	links := &h.Config.HLS
	if path := os.Getenv("HLS_SIGNING_KEY"); path != "" {
		key, _, err := session.LoadKey(path)
		if err != nil {
			return nil, fmt.Errorf("HLS_SIGNING_KEY: %w", err)
		}
		links.Key = key
	}
	if ttl := os.Getenv("HLS_TOKEN_TTL"); ttl != "" {
		d, err := time.ParseDuration(ttl)
		if err != nil {
			return nil, fmt.Errorf("HLS_TOKEN_TTL %q: need a duration such as 1h", ttl)
		}
		links.TTL = d
	}
	if path := os.Getenv("RELAY_SIGNING_KEY"); path != "" {
		signer, err := session.LoadSigner(path)
		if err != nil {
			return nil, fmt.Errorf("RELAY_SIGNING_KEY: %w", err)
		}
		h.Signer = signer
	}
	cdns := false
	if path := os.Getenv("DELIVERY_CONFIG"); path != "" {
		cfg, err := delivery.Load(path)
		if err != nil {
			return nil, fmt.Errorf("DELIVERY_CONFIG: %w", err)
		}
		if h.Broker, err = delivery.New(cfg); err != nil {
			return nil, fmt.Errorf("DELIVERY_CONFIG: %w", err)
		}
		for _, cdn := range cfg.CDNs {
			if err := links.For(cdn.URL).Check(); err != nil {
				return nil, fmt.Errorf("DELIVERY_CONFIG: cdn %q: %w", cdn.ID, err)
			}
		}
		if check := cfg.CDNCheck; check != nil && check.Broadcast != "" && !session.ValidBroadcast(check.Broadcast) {
			return nil, fmt.Errorf("DELIVERY_CONFIG: cdn_check: broadcast %q: need a name such as probe.hang", check.Broadcast)
		}
		if h.Signer != nil {
			h.Broker.UsageToken = h.Signer.UsageToken
		}
		h.Broker.PlaylistURL = func(template, broadcast string) string {
			url, _ := links.For(template).URL(broadcast, time.Now())
			return url
		}
		cdns = len(cfg.CDNs) > 0
	}
	// CDNs take the place of HLS_URL, which may then be left out.
	if links.Template != "" || !cdns {
		if err := links.Check(); err != nil {
			return nil, fmt.Errorf("HLS_URL: %w", err)
		}
	}
	return h, nil
}

// chatGateways lists the chat gateways on other servers, from CHAT_GATEWAYS_CONFIG, and signs
// tokens for them with CHAT_REMOTE_KEY. Without the first there are none, and pages use the
// gateways at home.
func chatGateways(db *pgxpool.Pool, service *auth.Service, ipBans bool) (*chatgateway.Handler, error) {
	none := chatgateway.New(chatgateway.Config{}, nil, db, service.SessionUser)
	path := os.Getenv("CHAT_GATEWAYS_CONFIG")
	if path == "" {
		return none, nil
	}
	if ipBans {
		// The check needs controld in front of the gateway (deploy/chat/README.md).
		log.Print("chat gateways on other servers are not used while IP bans are on")
		return none, nil
	}
	cfg, err := chatgateway.Load(path)
	if err != nil {
		return nil, fmt.Errorf("CHAT_GATEWAYS_CONFIG: %w", err)
	}
	key, err := chattoken.LoadPrivateKey(os.Getenv("CHAT_REMOTE_KEY"))
	if err != nil {
		return nil, fmt.Errorf("CHAT_REMOTE_KEY: %w", err)
	}
	return chatgateway.New(cfg, key, db, service.SessionUser), nil
}

// vodHandler serves past broadcasts from the bucket the recorder writes to,
// with the recorder's variables (services/recorder/README.md). Without
// RECORD_S3_ENDPOINT it answers 503.
func vodHandler(clientIP func(*http.Request) string) (*vod.Handler, error) {
	endpoint := os.Getenv("RECORD_S3_ENDPOINT")
	if endpoint == "" {
		return vod.New(nil, "", clientIP), nil
	}
	h, err := vod.NewS3(endpoint, os.Getenv("RECORD_S3_BUCKET"), cmp.Or(os.Getenv("RECORD_S3_REGION"), "auto"),
		os.Getenv("AWS_ACCESS_KEY_ID"), os.Getenv("AWS_SECRET_ACCESS_KEY"), os.Getenv("RECORD_PREFIX"), clientIP)
	if err != nil {
		return nil, fmt.Errorf("RECORD_S3_*: %w", err)
	}
	return h, nil
}

// imageStore is the bucket at EMOTE_S3_ENDPOINT, where channel emotes and avatars keep their
// images. Without it, uploads and images answer 503, and the store is nil.
func imageStore() (emote.Store, error) {
	endpoint := os.Getenv("EMOTE_S3_ENDPOINT")
	if endpoint == "" {
		return nil, nil
	}
	store, err := s3.New(endpoint, os.Getenv("EMOTE_S3_BUCKET"), cmp.Or(os.Getenv("EMOTE_S3_REGION"), "auto"),
		os.Getenv("EMOTE_S3_ACCESS_KEY_ID"), os.Getenv("EMOTE_S3_SECRET_ACCESS_KEY"))
	if err != nil {
		return nil, fmt.Errorf("EMOTE_S3_*: %w", err)
	}
	return store, nil
}

// qoeRetention is how long player QoE events are kept: QOE_RETENTION, 14 days
// by default.
func qoeRetention() (time.Duration, error) {
	value := os.Getenv("QOE_RETENTION")
	if value == "" {
		return 14 * 24 * time.Hour, nil
	}
	d, err := time.ParseDuration(value)
	if err != nil || d < time.Hour {
		return 0, fmt.Errorf("QOE_RETENTION %q: need a duration of 1h or more, such as 336h", value)
	}
	return d, nil
}

func config() (auth.Config, error) {
	cfg := auth.Config{
		SignupPauseFile: os.Getenv("SIGNUP_PAUSE_FILE"),
		PublicURL:       cmp.Or(os.Getenv("PUBLIC_URL"), "http://localhost:5180"),
		ChatTokenSecret: []byte(os.Getenv("CHAT_TOKEN_SECRET")),
		Stage: auth.StageConfig{
			URL:           os.Getenv("LIVEKIT_URL"),
			APIKey:        os.Getenv("LIVEKIT_API_KEY"),
			APISecret:     []byte(os.Getenv("LIVEKIT_API_SECRET")),
			FrontRowSeats: auth.DefaultFrontRowSeats,
		},
	}
	// INGEST_STREAMS is the list ingest.sh takes, which deploy/tv/install.sh writes to streams.env.
	slots, err := ingest.ParseStreams(os.Getenv("INGEST_STREAMS"))
	if err != nil {
		return cfg, fmt.Errorf("INGEST_STREAMS: %w", err)
	}
	cfg.Ingest = auth.IngestConfig{Host: os.Getenv("INGEST_HOST"), Slots: slots}
	if seats := os.Getenv("STAGE_FRONT_ROW_SEATS"); seats != "" {
		n, err := strconv.Atoi(seats)
		if err != nil || n < 0 {
			return cfg, fmt.Errorf("STAGE_FRONT_ROW_SEATS %q: need 0 or more", seats)
		}
		cfg.Stage.FrontRowSeats = n
	}
	if ttl := os.Getenv("SESSION_TTL"); ttl != "" {
		d, err := time.ParseDuration(ttl)
		if err != nil || d <= 0 {
			return cfg, fmt.Errorf("SESSION_TTL %q: need a duration such as 336h", ttl)
		}
		cfg.SessionTTL = d
	}
	if key := os.Getenv("TWO_FACTOR_KEY"); key != "" {
		b, err := hex.DecodeString(key)
		if err != nil || len(b) != auth.TwoFactorKeyBytes {
			// The value is a secret, so it is not repeated in the error.
			return cfg, fmt.Errorf("TWO_FACTOR_KEY: need %d bytes as hex (%d characters)", auth.TwoFactorKeyBytes, 2*auth.TwoFactorKeyBytes)
		}
		cfg.TwoFactorKey = b
	}
	if trust := os.Getenv("TRUST_PROXY"); trust != "" {
		b, err := strconv.ParseBool(trust)
		if err != nil {
			return cfg, fmt.Errorf("TRUST_PROXY %q: need true or false", trust)
		}
		cfg.TrustProxy = b
	}
	switch key, dir := os.Getenv("BREVO_API_KEY"), os.Getenv("MAIL_DIR"); {
	case key != "":
		cfg.Mailer = &auth.Brevo{
			BaseURL:  cmp.Or(os.Getenv("BREVO_BASE_URL"), "https://api.brevo.com/v3"),
			APIKey:   key,
			From:     cmp.Or(os.Getenv("MAIL_FROM"), "info@subcult.tv"),
			FromName: cmp.Or(os.Getenv("MAIL_FROM_NAME"), "Zaal"),
		}
	case dir != "":
		cfg.Mailer = &auth.DirMailer{Dir: dir}
	default:
		return cfg, fmt.Errorf("set BREVO_API_KEY to send email, or MAIL_DIR to write it to files")
	}
	return cfg, nil
}
