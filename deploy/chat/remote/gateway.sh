#!/usr/bin/env bash
# Runs the chat gateway on a server that is not ours, for as long as it can reach home:
#
#   gateway.sh <centrifugo> <centrifugo.json> <public key>
#
# NATS and the chat service are at home, behind the tunnel that home opens to this server. A
# gateway that lost it would keep its viewers, in a chat where nothing happens. So it stops
# then, and they go to another gateway. It also stops for a new certificate, which Centrifugo
# reads only at the start. systemd starts it again, and it waits here for the tunnel.
set -uo pipefail

centrifugo="$1" config="$2" public_key="$3"
nats="${CENTRIFUGO_BROKER_NATS_URL:?}"
chatd="${CENTRIFUGO_RPC_PROXY_ENDPOINT:?}"
certificate="${CENTRIFUGO_HTTP_SERVER_TLS_CERT_PEM:-/dev/null}"
# How long nothing may come through the tunnel, in ms. With what a page takes to notice, wait
# and join, its viewers are in chat again within 10 s (README.md).
patience=4000

now() { echo $((${EPOCHREALTIME/./} / 1000)); }
# answers <url>: whether anything at all is there. Any status will do.
answers() { curl -s -m 4 -o /dev/null "$1"; }
# The chat service, or NATS while the chat service restarts: with one of them the tunnel is up,
# and without the other the gateways at home are no better off. One that takes too long is a
# tunnel that hangs, so the other is not asked.
linked() {
  answers "${chatd%/centrifugo/*}/healthz"
  case $? in
    0) return 0 ;;
    28) return 1 ;;
  esac
  answers "http://${nats#ws://}/"
}

CENTRIFUGO_CLIENT_TOKEN_ED25519_PUBLIC_KEY="$(<"$public_key")" || exit 1
export CENTRIFUGO_CLIENT_TOKEN_ED25519_PUBLIC_KEY
echo "gateway.sh: waiting for the tunnel from home"
until answers "http://${nats#ws://}/"; do sleep 1; done
issued="$(stat -Lc %Y "$certificate")"

"$centrifugo" --config "$config" &
gateway=$!
trap 'kill "$gateway" 2>/dev/null; wait "$gateway"; exit 0' TERM INT
last="$(now)"
while kill -0 "$gateway" 2>/dev/null; do
  began="$(now)"
  if linked; then last="$began"; fi
  if (($(now) - last > patience)); then
    echo "gateway.sh: no answer from home for $patience ms; sending the viewers elsewhere" >&2
    break
  fi
  if [[ "$(stat -Lc %Y "$certificate")" != "$issued" ]]; then
    echo "gateway.sh: new certificate; restarting"
    break
  fi
  sleep 0.5
done
kill "$gateway" 2>/dev/null
wait "$gateway"
