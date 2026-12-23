#!/usr/bin/env bash
# Lets chat gateways on other servers work with this production server, or stops that. Off is
# how deploy/tv/install.sh leaves it (README.md, "Gateways on other servers"). Run from the
# repository root, after deploy/tv/build.sh and deploy/tv/install.sh:
#
#   sudo deploy/chat/remote-home.sh on
#   sudo deploy/chat/remote-home.sh off
#
# `on` makes a key for those gateways' tokens and one for the tunnels, once, and restarts NATS,
# the chat service and controld with a setting each. Chat pauses for some seconds; streams do
# not. It sends no viewer anywhere: remote.sh does. `off` ends every tunnel and keeps the keys
# and the list of gateways.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
units=/etc/systemd/system
etc=/etc/switch-tv/chat/remote
drop_in=50-chat-remote.conf

fail() {
  echo "remote-home.sh: $*" >&2
  exit 1
}
[[ $EUID -eq 0 ]] || fail "run with sudo"

restart() {
  systemctl daemon-reload
  # Clients of NATS connect again by themselves.
  systemctl restart switch-tv-nats.service switch-tv-chat.service switch-tv-control.service
}
turn_off() {
  local link
  systemctl stop 'switch-tv-chat-link@*.service'
  for link in "$units"/multi-user.target.wants/switch-tv-chat-link@*.service; do
    if [[ -L "$link" ]]; then systemctl disable --quiet "${link##*/}"; fi
  done
  rm -f "$units"/switch-tv-{nats,chat,control}.service.d/"$drop_in" "$units/switch-tv-chat-link@.service"
  ! id switch-chat-link >/dev/null 2>&1 || userdel switch-chat-link
  restart
}

case "${1:-}" in
  on) ;;
  off)
    turn_off
    echo "remote-home.sh: off; every viewer uses the gateways here. Remove the others with remote.sh uninstall"
    exit
    ;;
  *) fail "say on or off" ;;
esac

bin=/usr/local/lib/switch-tv/bin
if ! grep -qa CHAT_REMOTE_ADDR "$bin/chatd" || ! grep -qa CHAT_REMOTE_KEY "$bin/controld"; then
  fail "the installed chatd or controld is older than this; run deploy/tv/install.sh first"
fi

id switch-chat-link >/dev/null 2>&1 ||
  useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin switch-chat-link
install -d -m 755 "$etc"
[[ -s "$etc/token-key" ]] || (umask 077 && openssl genpkey -algorithm ed25519 -out "$etc/token-key")
openssl pkey -in "$etc/token-key" -pubout | install -m 644 /dev/stdin "$etc/token-key.pem"
[[ -s "$etc/link-key" ]] || ssh-keygen -q -t ed25519 -N '' -C 'chat gateway tunnel' -f "$etc/link-key"
[[ -e "$etc/gateways.json" ]] || install -m 644 /dev/stdin "$etc/gateways.json" <<<'{ "gateways": [] }'

# NATS keeps its settings, which it includes, and gets the second listener.
{
  echo 'include "../nats.conf"'
  cat "$root/deploy/tv/nats-remote.conf"
} | install -m 644 /dev/stdin "$etc/nats.conf"
checked="$("$bin/nats-server" --config "$etc/nats.conf" -t 2>&1)" || fail "$checked"

# unit <name>: writes a drop-in for a unit from standard input.
unit() {
  install -d -m 755 "$units/$1.service.d"
  { echo '# Written by deploy/chat/remote-home.sh.' && cat; } | install -m 644 /dev/stdin "$units/$1.service.d/$drop_in"
}
unit switch-tv-nats <<EOF
[Service]
ExecStart=
ExecStart=$bin/nats-server --config $etc/nats.conf
EOF
unit switch-tv-chat <<EOF
[Service]
Environment=CHAT_REMOTE_ADDR=127.0.0.1:4769
Environment=CHAT_REMOTE_PUBLIC_KEY=$etc/token-key.pem
EOF
unit switch-tv-control <<EOF
[Service]
Environment=CHAT_GATEWAYS_CONFIG=$etc/gateways.json
Environment=CHAT_REMOTE_KEY=%d/chat-token-key
LoadCredential=chat-token-key:$etc/token-key
EOF
install -m 644 "$root/deploy/chat/switch-tv-chat-link@.service" "$units/switch-tv-chat-link@.service"
restart
# The tunnels there were before `off`.
for host_key in "$etc"/*.known_hosts; do
  [[ -e "$host_key" ]] || continue
  id="${host_key##*/}"
  systemctl enable --quiet --now "switch-tv-chat-link@${id%.known_hosts}.service"
done

# answers <url>
answers() { curl -s -m 2 -o /dev/null "$1"; }
for _ in $(seq 30); do
  if answers http://127.0.0.1:4768/ && answers http://127.0.0.1:4769/healthz && curl -fs -m 2 -o /dev/null http://127.0.0.1:4701/healthz; then
    echo "remote-home.sh: on; add a gateway with deploy/chat/remote.sh"
    exit
  fi
  sleep 1
done
turn_off
fail "turned off again: NATS, the chat service or controld did not start with it (journalctl -u switch-tv-nats -u switch-tv-chat -u switch-tv-control)"
