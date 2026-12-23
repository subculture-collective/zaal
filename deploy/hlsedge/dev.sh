#!/usr/bin/env bash
# Builds and runs the LL-HLS edge on this machine, in front of `make packager`.
# Stops on Ctrl-C. README.md here explains it and lists the HLS_EDGE_* settings.
#
# Environment (optional):
#   HLS_SIGNING_KEY  the private key controld signs LL-HLS tokens with; the edge
#                    gets its public half   default .tools/hls-signing.jwk, made if missing
#   HLS_EDGE_*       passed to the edge
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
key="${HLS_SIGNING_KEY:-$root/.tools/hls-signing.jwk}"
export HLS_EDGE_LISTEN="${HLS_EDGE_LISTEN:-127.0.0.1:4474}"
bin="$root/.tools/bin/hlsedge-${HLS_EDGE_LISTEN##*:}"

if [[ ! -e "$key" && -z "${HLS_SIGNING_KEY:-}" ]]; then
  env -u MOQ_BIN "${MOQ_BIN:-$root/.tools/bin/moq}" auth generate --algorithm EdDSA --out "$key"
fi
(cd "$root/control" && go build -o "$bin" ./cmd/hlsedge)
HLS_EDGE_KEYS="$("$bin" public-key "$key")"
export HLS_EDGE_KEYS
# exec, so that a signal reaches it.
exec "$bin"
