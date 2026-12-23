#!/usr/bin/env bash
# Runs one region of scale.mjs's tree on another server until Ctrl-C, and then removes it
# there. The server needs nothing but a shell, curl and tar; this brings the rest, and never
# the signing key. Start scale.mjs first, with `--part home` and the same tree.
#
# Usage: scale-region.sh <ssh host> <region id> <tree.json> <scale.mjs's --dir> \
#          [relay worker threads] [address for an LL-HLS edge, such as 203.0.113.7:8480]
#
# To kill the region during a test:
#   ssh <ssh host> 'kill -9 -- -$(cat /tmp/zaal-scale-<region id>/pgid)'
# shellcheck disable=SC2029 # the region's name is meant to be filled in here
set -euo pipefail

host="$1" region="$2" tree="$3" stack="$4" workers="${5:-}" edge="${6:-}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
remote="/tmp/zaal-scale-$region"
[[ "$region" =~ ^[a-z0-9-]+$ && "$workers$edge" =~ ^[0-9.:]*$ ]] || { echo "scale-region: see the usage in $0" >&2; exit 2; }

here="$(mktemp -d)"
trap 'rm -rf "$here"; ssh "$host" "rm -rf $remote"' EXIT
trap 'exit 130' INT TERM HUP
mkdir -p "$here"/{keys,.tools/bin,deploy/relay,web/e2e,tools/load}
cp "$root"/.tools/bin/{moq,moq-relay} "$(node -p process.execPath)" "$here/.tools/bin/"
cp "$root"/deploy/relay/{local-tree.mjs,tree.mjs,tree-relay.toml} "$here/deploy/relay/"
cp "$root/web/e2e/publish-barcode.ts" "$here/web/e2e/"
cp "$root/tools/load/relay-cost.sh" "$here/tools/load/"
cp "$tree" "$here/tree.json"
cp "$stack"/{relay.crt,relay.key,ca.crt,watch-only.jwk,peer.jwt} "$here/keys/"
if [[ -n "$edge" ]]; then
  cp "$stack/hlsedge" "$here/.tools/bin/"
  { cat "$stack/hls-edge.env"; echo "HLS_EDGE_LISTEN=$edge"; } >"$here/keys/hls-edge.env"
fi
cat >"$here/run.sh" <<EOF
cd $remote
echo \$\$ >pgid
ulimit -n "\$(ulimit -Hn)"
if [ -e keys/hls-edge.env ]; then
  (set -a; . keys/hls-edge.env; exec .tools/bin/hlsedge) >keys/hls-edge.log 2>&1 &
fi
.tools/bin/node deploy/relay/local-tree.mjs --part $region --tree tree.json --dir keys \\
  --relay-env MOQ_QUIC_GSO=true ${workers:+--relay-env MOQ_RUNTIME_WORKERS=$workers} &
# Its standard input is the connection, and everything here ends with it.
cat >/dev/null
kill -TERM -\$\$
EOF
# A run that was cut off may have left relays there.
ssh "$host" "umask 077; [ ! -s $remote/pgid ] || kill -9 -- -\$(cat $remote/pgid) 2>/dev/null; rm -rf $remote; mkdir $remote"
tar -C "$here" -cz . | ssh "$host" "tar -C $remote -xzm"
exec 3< <(exec sleep infinity)
open=$!
trap 'kill $open; rm -rf "$here"; ssh "$host" "rm -rf $remote"' EXIT
ssh "$host" "setsid -w sh $remote/run.sh" <&3
