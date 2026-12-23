#!/usr/bin/env bash
# Turns signed LL-HLS URLs on or off on the production server. Off is how
# deploy/tv/install.sh leaves it: /hls/ is open and controld hands out plain URLs.
# Run from the repository root, after deploy/tv/build.sh and deploy/tv/install.sh,
# while nobody is live: viewers on LL-HLS lose their picture once.
#
#   sudo deploy/hlsedge/install.sh on
#   sudo deploy/hlsedge/install.sh off
#
# `on` puts the edge between the web front and the packager and gives controld a
# key. It restarts controld and the web front, never ingest, the relay or the
# packager, and turns itself off again if the result does not check out. The key
# is made once and kept, also by `off`. README.md here explains the parts.
#
# Environment:
#   HLS_URL  where viewers are sent, once a CDN or an edge on another server is in
#            front, such as https://edge.example/{token}/{broadcast}/index.m3u8.
#            Kept for later runs. Set but empty: back to the web front.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
here="$root/deploy/hlsedge"
bin=/usr/local/lib/switch-tv/bin
etc=/etc/switch-tv
units=/etc/systemd/system
edge=127.0.0.1:4717
control_conf="$units/switch-tv-control.service.d/50-hls-tokens.conf"
web_conf="$units/switch-tv-web.service.d/50-hls-tokens.conf"

fail() {
  echo "hlsedge: $*" >&2
  exit 1
}
[[ $EUID -eq 0 ]] || fail "run with sudo"

turn_off() {
  rm -f "$control_conf" "$web_conf"
  systemctl daemon-reload
  systemctl restart switch-tv-control.service switch-tv-web.service
  systemctl disable --now switch-tv-hlsedge.service 2>/dev/null || true
  rm -f "$units/switch-tv-hlsedge.service"
  systemctl daemon-reload
}

case "${1:-}" in
  on) ;;
  off)
    turn_off
    echo "hlsedge: off; /hls/ is open again"
    exit
    ;;
  *) fail "say on or off" ;;
esac

[[ -x "$root/.tools/bin/hlsedge" ]] || fail "run deploy/tv/build.sh first"
grep -q HLS_UPSTREAM "$etc/web/Caddyfile" ||
  fail "the installed web front is older than this; run deploy/tv/install.sh first"
# shellcheck disable=SC1091
source "$etc/site.env"
front="http://${LAN_ADDRESS:?}:4700"

install -d -m 755 "$etc/hls"
key="$etc/hls/signing.jwk"
if [[ ! -s "$key" ]]; then
  (umask 077 && "$bin/moq" auth generate --algorithm EdDSA --out "$key")
fi
chown root:root "$key"
chmod 600 "$key"
[[ -n "${HLS_URL+set}" ]] && printf '%s\n' "$HLS_URL" >"$etc/hls/url"
url='/hls/{token}/{broadcast}/index.m3u8'
[[ -s "$etc/hls/url" ]] && url="$(<"$etc/hls/url")"
[[ "$url" == *'{token}/{broadcast}/'* ]] || fail "HLS_URL needs {token}/{broadcast}/ in it"

install -m 755 "$root/.tools/bin/hlsedge" "$bin/hlsedge"
cat >"$etc/hls/edge.env" <<EOF
# Written by deploy/hlsedge/install.sh. The packager is switch-tv-packager.
HLS_EDGE_LISTEN=$edge
HLS_EDGE_ORIGIN=http://127.0.0.1:4707
HLS_EDGE_KEYS=$("$bin/hlsedge" public-key "$key")
METRICS_ADDR=127.0.0.1:9108
EOF
install -m 644 "$here/switch-tv-hlsedge.service" "$units/switch-tv-hlsedge.service"
systemctl daemon-reload
systemctl enable switch-tv-hlsedge.service
systemctl restart switch-tv-hlsedge.service
for _ in $(seq 20); do curl -fs -o /dev/null "http://$edge/healthz" && break; sleep 0.5; done
curl -fs -o /dev/null "http://$edge/healthz" ||
  fail "the edge or the packager does not answer; nothing changed for viewers (journalctl -u switch-tv-hlsedge)"

install -d -m 755 "${control_conf%/*}" "${web_conf%/*}"
cat >"$control_conf" <<EOF
# Written by deploy/hlsedge/install.sh.
[Service]
Environment=HLS_URL=$url
Environment=HLS_SIGNING_KEY=%d/hls.jwk
LoadCredential=hls.jwk:$key
EOF
cat >"$web_conf" <<EOF
# Written by deploy/hlsedge/install.sh.
[Service]
Environment=HLS_UPSTREAM=$edge
EOF
systemctl daemon-reload
systemctl restart switch-tv-control.service switch-tv-web.service

# The front refuses a playlist without a token and serves the probe's with one. A
# missing probe (404) says nothing about tokens, so it only costs the wait.
token() { "$bin/hlsedge" sign -key "$key" -ttl 5m probe.hang; }
status() { curl -s -o /dev/null -w '%{http_code}' "$front/hls/$1" || true; }
for _ in $(seq 30); do
  signed="$(curl -fs "http://127.0.0.1:4701/api/session?broadcast=probe.hang" | grep -o '"hls_expires_in"' || true)"
  plain="$(status probe.hang/index.m3u8)" good="$(status "$(token)/probe.hang/index.m3u8")"
  [[ -n "$signed" && "$plain" == 403 && "$good" == 200 ]] && break
  sleep 1
done
if [[ -z "$signed" || "$plain" != 403 || ! "$good" =~ ^(200|404)$ ]]; then
  turn_off
  fail "turned off again: without a token the front answered $plain (want 403), with one $good (want 200), and controld signs: ${signed:-no}"
fi
[[ "$good" == 200 ]] || echo "hlsedge: probe.hang is not packaged, so no stream was tried" >&2
echo "hlsedge: on; viewers get $url"
echo "hlsedge: for an edge on another server, HLS_EDGE_KEYS=$("$bin/hlsedge" public-key "$key")"
