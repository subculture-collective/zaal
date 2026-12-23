#!/usr/bin/env bash
# Turns a fresh Debian 13 server into a chat gateway, or upgrades it, and sends viewers to it
# (README.md, "Gateways on other servers"). Run on the production server, after
# `remote-home.sh on`, from the repository root, as a user who can use sudo:
#
#   deploy/chat/remote.sh deploy <id> <public host name> [<ssh arguments>]
#   deploy/chat/remote.sh use <id> [<weight>]
#   deploy/chat/remote.sh status <id> [<ssh arguments>]
#   deploy/chat/remote.sh revoke <id>
#   deploy/chat/remote.sh uninstall <id> [<ssh arguments>]
#
# deploy installs the gateway and the tunnel to it, and sends nobody there. use does: weight is
# its share of the viewers next to the other gateways', 1 if not given; at 0 it is a spare.
# revoke cuts a server off at once, reachable or not, and touches no other. uninstall is revoke,
# and then removes everything from the server. The SSH arguments default to root@<host>.
#
# The server gets public keys only. Whoever takes it over can sign in nobody and log in nowhere.
#
#   CHAT_ORIGINS       the pages that may connect       https://zaal.subcult.tv
#   CONNECTION_LIMIT   viewers it takes at most         40000
#   LINK_PORT          its SSH port, for the tunnel     22
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
etc=/etc/switch-tv/chat/remote

fail() {
  echo "remote.sh: $*" >&2
  exit 1
}
usage() {
  sed -n '6,10s/^# *//p' "$0" >&2
  exit 1
}
as_root() { if [[ $EUID -eq 0 ]]; then "$@"; else sudo "$@"; fi; }

command="${1:-}" id="${2:-}"
[[ "$command" =~ ^(deploy|use|status|revoke|uninstall)$ && -n "$id" ]] || usage
[[ "$id" =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || fail "'$id': an id has lower-case letters, digits and hyphens"
shift 2
[[ -e "$etc/token-key.pem" && -e /etc/systemd/system/switch-tv-chat-link@.service ]] ||
  fail "run sudo deploy/chat/remote-home.sh on first"
link="switch-tv-chat-link@$id.service"

if [[ "$command" == deploy ]]; then
  [[ $# -ge 1 ]] || usage
  host="$1"
  shift
  [[ "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || fail "'$host' is not a host name"
else
  [[ -e "$etc/$id.env" ]] || fail "there is no gateway $id; ls $etc"
  host="$(sed -n 's/^LINK_HOST=//p' "$etc/$id.env")"
fi

# list <id> <url> <weight>: puts a gateway in controld's list, or with no URL takes it out, and
# restarts controld, which takes about a second and cuts no stream or chat.
list() {
  local changed
  # shellcheck disable=SC2016
  changed="$(node -e '
    const [file, id, url, weight] = process.argv.slice(1);
    const { gateways } = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const others = gateways.filter((gateway) => gateway.id !== id);
    if (url) others.push({ id, url, weight: Number(weight) });
    console.log(JSON.stringify({ gateways: others }, null, 2));
  ' "$etc/gateways.json" "$@")"
  [[ "$changed" != "$(<"$etc/gateways.json")" ]] || return 0
  as_root install -m 644 /dev/stdin "$etc/gateways.json" <<<"$changed"
  as_root systemctl restart switch-tv-control.service
}
# healthy: whether the gateway answers a browser. Without its tunnel it does not run.
healthy() {
  [[ "$(curl -s -m 4 -o /dev/null -w '%{http_code}' "https://$host/connection/websocket")" == 400 ]]
}

case "$command" in
  use)
    weight="${1:-1}"
    [[ "$weight" =~ ^[0-9]{1,3}$ ]] || fail "'$weight' is not a weight from 0 to 999"
    healthy || fail "https://$host does not answer as a gateway; see remote.sh status $id"
    list "$id" "wss://$host/connection/websocket" "$weight"
    echo "remote.sh: new viewers use $id; those already in chat stay where they are"
    exit
    ;;
  revoke | uninstall)
    as_root systemctl disable --quiet --now "$link"
    list "$id"
    # Without its host key the tunnel cannot come back. Its address stays, for uninstall.
    as_root rm -f "$etc/$id.known_hosts"
    echo "remote.sh: $id is cut off: no tunnel, and no page is sent there"
    [[ "$command" == uninstall ]] || exit 0
    ;;
esac
[[ $# -gt 0 ]] || set -- "root@$host"

if [[ "$command" != deploy ]]; then
  ssh "$@" bash -s -- "$command" <"$here/remote/setup.sh"
  if [[ "$command" == status ]]; then
    printf '%-34s %s\n' "$link here" "$(systemctl is-active "$link" || true)"
    printf '%-34s %s\n' "answers browsers" "$(healthy && echo yes || echo no)"
  else
    as_root rm "$etc/$id.env"
  fi
  exit
fi

"$root/scripts/install-chat.sh"
"$root/deploy/relay/lego.sh" "$root/.tools/bin/lego"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cp "$root"/.tools/bin/{centrifugo,lego} "$tmp/bin/"
cp "$here"/remote/* "$here/centrifugo.json" "$etc/token-key.pem" "$etc/link-key.pub" "$tmp/"
acme=/var/lib/switch-tv/acme/certificates
cat >"$tmp/chat.env" <<EOF
# Written by deploy/chat/remote.sh.
CHAT_HOST=$host
CENTRIFUGO_HTTP_SERVER_TLS_CERT_PEM=$acme/$host.crt
CENTRIFUGO_HTTP_SERVER_TLS_KEY_PEM=$acme/$host.key
CENTRIFUGO_CLIENT_ALLOWED_ORIGINS=${CHAT_ORIGINS:-https://zaal.subcult.tv}
CENTRIFUGO_CLIENT_CONNECTION_LIMIT=${CONNECTION_LIMIT:-40000}
EOF

echo "remote.sh: sending $id to its server"
tar -C "$tmp" --owner=0 --group=0 -cz . | ssh "$@" '
  set -e
  umask 077
  dir="$(mktemp -d)"
  trap "rm -rf \"$dir\"" EXIT
  tar -C "$dir" -xmz
  bash "$dir/setup.sh" deploy'

# The host key comes over the connection that the caller's SSH just trusted, so the tunnel
# trusts the same server and no other.
port="${LINK_PORT:-22}"
name="$host"
[[ "$port" == 22 ]] || name="[$host]:$port"
key="$(ssh "$@" cat /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f1,2)"
[[ "$key" == ssh-ed25519\ * ]] || fail "the server has no ed25519 host key"
as_root install -m 644 /dev/stdin "$etc/$id.known_hosts" <<<"$name $key"
as_root install -m 644 /dev/stdin "$etc/$id.env" <<<"LINK_HOST=$host"$'\n'"LINK_PORT=$port"
as_root systemctl enable --quiet "$link"
as_root systemctl restart "$link"
for _ in $(seq 30); do
  if healthy; then
    echo "remote.sh: $id answers at wss://$host/connection/websocket; send viewers there with: remote.sh use $id"
    exit
  fi
  sleep 1
done
fail "installed, but https://$host does not answer after 30 s: remote.sh status $id, and journalctl -u $link here"
