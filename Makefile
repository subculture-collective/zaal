# Ingest streams as <name>.hang:<srt-port>:<whip-port>[:<rtmp-port>], separated by spaces.
STREAMS ?= live.hang:4481:4482:4479
# Streams to transcode. <name>.hang:source-only publishes no ladder for one.
TRANSCODE_STREAMS ?= live.hang
# Streams to serve as LL-HLS too, marked the same way.
HLS_STREAMS ?= $(TRANSCODE_STREAMS)
# Streams to record, marked the same way.
RECORD_STREAMS ?= $(TRANSCODE_STREAMS)
# Streams whose Stage room is mixed in, as <name>.hang:<mix-port>; give the same
# mix port as the fifth field in STREAMS.
MIX_STREAMS ?= live.hang:4478

.PHONY: dev ingest chat control stage mix transcode packager hls-edge record check check-rust check-go check-ingest check-transcode check-mixer check-web check-load check-relay check-forward e2e e2e-light e2e-visual e2e-visual-update e2e-transcode e2e-failover e2e-record e2e-tree e2e-cdn e2e-forward relay-tree load load-fleet load-chat chaos probe-alert fmt

# Web dependencies, reinstalled when the lockfile changes.
web_deps = web/node_modules/.package-lock.json

$(web_deps): web/package.json web/package-lock.json
	cd web && npm ci

dev: $(web_deps)
	scripts/install-moq.sh
	scripts/dev.sh

# Ingest listeners for the relay `make dev` runs. See services/ingest/README.md.
ingest:
	scripts/install-moq.sh
	services/ingest/ingest.sh $(STREAMS)

# NATS, the chat service and one Centrifugo gateway. See deploy/chat/README.md.
chat:
	scripts/install-chat.sh
	deploy/chat/dev.sh

# Postgres and controld, the account API. See control/README.md.
control:
	deploy/control/dev.sh

# LiveKit for Stage rooms, on loopback. See deploy/stage/README.md.
stage:
	scripts/install-livekit.sh
	deploy/stage/dev.sh

# The Stage mix into each stream's broadcast. See services/mixer/README.md.
mix: $(web_deps)
	cd web && npx --no-install playwright install chromium
	node services/mixer/mixer.mjs $(MIX_STREAMS)

# Rendition ladders on the same relay. See services/transcode/README.md.
transcode:
	scripts/install-moq.sh
	services/transcode/transcode.sh $(TRANSCODE_STREAMS)

# LL-HLS of the same streams. See services/packager/README.md.
packager:
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	services/packager/packager.sh $(HLS_STREAMS)

# The packager's LL-HLS for viewers with a token only. See deploy/hlsedge/README.md.
hls-edge:
	scripts/install-moq.sh
	deploy/hlsedge/dev.sh

# Every rendition to an S3-compatible bucket; needs RECORD_S3_* set. See
# services/recorder/README.md.
record:
	scripts/install-moq.sh
	services/recorder/recorder.sh $(RECORD_STREAMS)

check: check-rust check-go check-ingest check-transcode check-mixer check-web check-load check-relay check-forward

check-rust:
	cd services && cargo fmt --all --check
	cd services && cargo clippy --workspace --all-targets --locked -- -D warnings
	cd services && cargo test --workspace --locked

# The dashboard test reads deploy/monitoring, outside the Go module, so a cached
# result of it could be stale. So do the link previews' tests: web/index.html.
check-go:
	scripts/install-chat.sh
	cd control && unformatted="$$(gofmt -l .)" && { [ -z "$$unformatted" ] || { echo "gofmt needed: $$unformatted"; exit 1; }; }
	cd control && go vet ./...
	cd control && go test ./...
	cd control && go test -count=1 -run '^TestDashboard' ./qoe
	cd control && go test -count=1 -run '^TestThePlainEntry' ./card

check-ingest:
	node --test services/ingest/ingest.test.mjs

check-transcode:
	node --test services/transcode/transcode.test.mjs

check-mixer: $(web_deps)
	cd web && npx --no-install biome ci ../services/mixer
	node --test services/mixer/mixer.test.mjs

check-web: $(web_deps)
	cd web && npm run lint
	cd web && npx --no-install biome ci ../deploy/chat/*.mjs
	cd web && npm test
	cd web && npm run budget

check-load: $(web_deps)
	cd web && npx --no-install biome ci ../tools/load ../tools/chaos ../deploy/probe ../deploy/hlsedge/*.mjs ../deploy/hlsedge/cdn
	node --test tools/load/load.test.mjs tools/load/fleet.test.mjs tools/chaos/impact.test.mjs deploy/probe/probe.test.mjs deploy/hlsedge/cdn/token.test.mjs
	cd tools/load/viewer && cargo fmt --check
	cd tools/load/viewer && cargo clippy --all-targets --locked -- -D warnings
	cd tools/load/viewer && cargo test --locked

check-relay: $(web_deps)
	cd web && npx --no-install biome ci ../deploy/relay/*.mjs ../deploy/relay/*.json
	node --test deploy/relay/tree.test.mjs

# In the viewer's target directory, which has the same moq-dev crates built.
check-forward:
	cd services/forward && cargo fmt --check
	cd services/forward && CARGO_TARGET_DIR=../../tools/load/viewer/target cargo clippy --all-targets --locked -- -D warnings
	cd services/forward && CARGO_TARGET_DIR=../../tools/load/viewer/target cargo test --locked

# The packager and recorder are built one at a time, as packager.sh and recorder.sh do: a joint
# build picks other dependency features, and the first test to record would compile them again.
e2e: $(web_deps)
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	scripts/install-chat.sh
	scripts/install-livekit.sh
	scripts/install-garage.sh
	cd services && cargo build --release --locked -p switch-tv-packager
	cd services && cargo build --release --locked -p switch-tv-recorder
	cd web && npx playwright install chromium
	cd web && npm run e2e

# Viewer flows in Chromium, Firefox and WebKit, with no media stack. See web/e2e-light/README.md.
e2e-light: $(web_deps)
	cd web && npx playwright install chromium firefox webkit
	cd web && npm run e2e:light

# Screenshots of the main pages against web/e2e-visual/baselines/, in Playwright's container
# (needs Docker). The second writes new baselines. See web/e2e-visual/README.md.
e2e-visual:
	scripts/visual.sh

e2e-visual-update:
	scripts/visual.sh --update

# Synthetic viewers on a local stack of its own, with a report. See tools/load/README.md.
LOAD_ARGS ?=
load: $(web_deps)
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	cd web && npx --no-install playwright install chromium
	cd tools/load/viewer && cargo build --release --locked
	node tools/load/load.mjs $(LOAD_ARGS)

# Viewers from several machines at once, over SSH, of relays and playlists already up.
# FLEET_ARGS names the hosts and what to watch. See tools/load/README.md#several-machines.
FLEET_ARGS ?=
load-fleet:
	cd tools/load/viewer && cargo build --release --locked
	node tools/load/fleet.mjs $(FLEET_ARGS)

# Stops a local test stream and waits for the probe's alert to fire (about 15
# minutes; needs Docker). See deploy/monitoring/README.md.
probe-alert: $(web_deps)
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	cd tools/load/viewer && cargo build --release --locked
	node deploy/probe/alert-test.mjs

# 50 chat messages a second to 1,000 connections for a minute. See deploy/chat/README.md.
load-chat:
	scripts/install-chat.sh
	cd control && CHAT_LOAD=1 go test -count=1 -run '^TestLoad$$' -v ./chat

# Relays, CDNs, chat gateways and transcoders that fail while people watch, each against a
# threshold; RUN names one or more of them. See tools/chaos/README.md.
RUN ?=
CHAOS_ARGS ?=
chaos: $(web_deps)
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	scripts/install-chat.sh
	cd services && cargo build --release --locked -p switch-tv-packager
	cd web && npx --no-install playwright install chromium
	cd tools/load/viewer && cargo build --release --locked
	node tools/chaos/chaos.mjs $(CHAOS_ARGS) $(RUN)

# The real ladder, checked through the moq CLI. Passes only with TRANSCODE_ENCODER=hardware
# and TRANSCODE_DECODER=hardware, on a machine whose GPU is free.
e2e-transcode:
	scripts/install-moq.sh
	node --test services/transcode/ladder.e2e.mjs

# Transcoders that fail while players watch the ladder. See services/transcode/README.md.
e2e-failover: $(web_deps)
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	cd services && cargo build --release --locked -p switch-tv-packager
	cd web && npx --no-install playwright install chromium
	node --test services/transcode/failover.e2e.mjs

# A 60 s broadcast recorded to a local Garage through two recorder restarts.
e2e-record:
	scripts/install-moq.sh
	scripts/install-garage.sh
	node --test services/recorder/record.e2e.mjs

# One broadcast through relays in two regions, with relays killed under its viewers. The
# second starts that tree and leaves it running. See deploy/relay/README.md.
e2e-tree:
	scripts/install-moq.sh
	cd tools/load/viewer && cargo build --release --locked
	node --test --test-reporter=spec deploy/relay/tree.e2e.mjs

# Two CDNs, one of which fails while viewers arrive. See deploy/hlsedge/README.md.
e2e-cdn:
	scripts/install-moq.sh
	scripts/install-mediamtx.sh
	cd services && cargo build --release --locked -p switch-tv-packager
	node --test --test-reporter=spec deploy/hlsedge/steering.e2e.mjs

relay-tree:
	scripts/install-moq.sh
	node deploy/relay/local-tree.mjs

# Public streams on a second relay that stands in for another vendor's, through restarts,
# a privacy change and token rotation (about 2 minutes). See services/forward/README.md.
e2e-forward:
	scripts/install-moq.sh
	cd services/forward && cargo build --release --locked
	cd control && FORWARD_E2E=1 go test -count=1 -run '^TestVendorRelay$$' -v ./forward

fmt: $(web_deps)
	cd services && cargo fmt --all
	cd tools/load/viewer && cargo fmt
	cd services/forward && cargo fmt
	cd control && gofmt -w .
	cd web && npm run format && npx --no-install biome check --write ../tools/load ../tools/chaos ../deploy/probe ../deploy/hlsedge/*.mjs ../deploy/hlsedge/cdn ../deploy/relay/*.mjs ../deploy/relay/*.json
