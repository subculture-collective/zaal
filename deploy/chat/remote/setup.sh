#!/usr/bin/env bash
# The part of remote.sh that runs on the gateway's server, as root:
#
#   setup.sh deploy       installs or upgrades from the files beside it
#   setup.sh status
#   setup.sh uninstall
#
# deploy can run again at any time. It restarts only what changed.
set -euo pipefail

lib=/usr/local/lib/switch-tv
etc=/etc/switch-tv
acme=/var/lib/switch-tv/acme
units=/etc/systemd/system
sshd=/etc/ssh/sshd_config.d/switch-tv-chat.conf

die() {
  echo "setup.sh: $*" >&2
  exit 1
}
[[ $EUID -eq 0 ]] || die "needs root"
# The production server keeps its keys and services in the same folders.
[[ ! -e "$etc/relay-auth/signing.jwk" && ! -e "$etc/chat/token-secret" ]] ||
  die "this server has the site's keys, so it is the production server; nothing was changed"
[[ ! -e "$etc/relay.env" ]] || die "this server has a relay, which needs port 443 too; nothing was changed"

deploy() {
  local here
  here="$(cd "$(dirname "$0")" && pwd)"

  # Before anything changes: do these binaries run here at all?
  [[ "$(uname -m)" == x86_64 ]] || die "the binaries are for x86_64, and this is $(uname -m)"
  "$here/bin/centrifugo" version >/dev/null || die "centrifugo does not run here"
  "$here/bin/lego" --version >/dev/null || die "lego does not run here"
  local missing=()
  command -v nft >/dev/null || missing+=(nftables)
  command -v curl >/dev/null || missing+=(curl)
  [[ -e /etc/ssl/certs/ca-certificates.crt ]] || missing+=(ca-certificates)
  if ((${#missing[@]})); then
    apt-get -qq update
    DEBIAN_FRONTEND=noninteractive apt-get -qq install -y "${missing[@]}" >/dev/null
  fi

  local user
  for user in switch-chat switch-chat-link; do
    id "$user" >/dev/null 2>&1 ||
      useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
  done
  install -d -m 755 "$lib" "$lib/bin" "$etc" /var/lib/switch-tv
  install -d -m 750 -o switch-chat -g switch-chat "$acme"

  # put <mode> <file> <destination> <unit>...: installs a file, and notes the units that have
  # to restart if it is not what was there.
  local -A stale=()
  put() {
    local mode="$1" from="$2" to="$3" unit
    shift 3
    cmp -s "$from" "$to" && return
    install -m "$mode" -o root -g root "$from" "$to.new"
    mv "$to.new" "$to"
    for unit in "$@"; do stale[$unit]=1; done
  }
  local gateway=switch-tv-chat-gateway firewall=switch-tv-chat-firewall
  put 755 "$here/bin/centrifugo" "$lib/bin/centrifugo" "$gateway"
  put 755 "$here/bin/lego" "$lib/bin/lego"
  put 755 "$here/gateway.sh" "$lib/gateway.sh" "$gateway"
  put 644 "$here/centrifugo.json" "$etc/centrifugo.json" "$gateway"
  put 644 "$here/chat.env" "$etc/chat.env" "$gateway"
  put 644 "$here/token-key.pem" "$etc/token-key.pem" "$gateway"
  put 644 "$here/link-key.pub" "$etc/link-key.pub"
  put 644 "$here/chat.sysctl" "$etc/chat.sysctl" "$firewall"

  # The port this SSH connection came in on stays open.
  local ssh_port="${SSH_CONNECTION##* }"
  [[ "$ssh_port" =~ ^[0-9]+$ ]] || die "run this through SSH, so the firewall leaves its port open"
  sed -i "s/{SSH_PORT}/$ssh_port/" "$here/chat.nft"
  put 644 "$here/chat.nft" "$etc/chat.nft" "$firewall"
  put 644 "$here/sshd.conf" "$sshd" ssh
  local unit
  for unit in "$here"/*.service "$here"/*.timer; do
    unit="${unit##*/}"
    put 644 "$here/$unit" "$units/$unit" "${unit%.service}"
  done
  systemctl daemon-reload
  if [[ -n "${stale[ssh]:-}" ]]; then
    # Never leave the server with an SSH server that does not start.
    sshd -t || { rm "$sshd" && die "this server's sshd refuses $sshd; it was removed again"; }
    systemctl reload ssh
  fi

  systemctl enable --quiet "$firewall"
  if [[ -n "${stale[$firewall]:-}" ]]; then systemctl restart "$firewall"; fi

  # shellcheck disable=SC1091
  source "$etc/chat.env"
  if [[ ! -e "$acme/certificates/$CHAT_HOST.crt" ]] && ! systemctl start switch-tv-chat-cert; then
    journalctl -u switch-tv-chat-cert -n 15 --no-pager -o cat >&2
    die "no certificate. $CHAT_HOST has to resolve to this server, and port 80 to be open; then run this again"
  fi
  systemctl enable --quiet --now switch-tv-chat-cert.timer
  systemctl enable --quiet "$gateway"
  if [[ -n "${stale[$gateway]:-}" ]]; then
    echo "restarting $gateway"
    systemctl restart "$gateway"
  else
    systemctl start "$gateway"
  fi
}

status() {
  [[ -e "$etc/chat.env" ]] || die "no chat gateway is installed here"
  # shellcheck disable=SC1091
  source "$etc/chat.env"
  local unit
  for unit in switch-tv-chat-{firewall,gateway}.service switch-tv-chat-cert.timer; do
    printf '%-34s %s\n' "$unit" "$(systemctl is-active "$unit" || true)"
  done
  printf '%-34s %s\n' "centrifugo" "$("$lib/bin/centrifugo" version | head -n 1)"
  printf '%-34s %s\n' "certificate until" \
    "$(openssl x509 -noout -enddate -in "$acme/certificates/$CHAT_HOST.crt" | cut -d= -f2)"
  if curl -s -m 4 -o /dev/null http://127.0.0.1:4768/; then
    printf '%-34s %s\n' "tunnel from home" up
  else
    printf '%-34s %s\n' "tunnel from home" down
  fi
  printf '%-34s %s\n' "viewers connected" "$(curl -s -m 4 http://127.0.0.1:9105/metrics |
    awk '/^centrifugo_node_num_clients/ {print $2; found = 1} END {if (!found) print "none: the gateway is stopped"}')"
}

uninstall() {
  systemctl disable --quiet --now switch-tv-chat-cert.timer \
    switch-tv-chat-{gateway,firewall}.service 2>/dev/null || true
  rm -f "$units"/switch-tv-chat-{gateway,cert,firewall}.service "$units/switch-tv-chat-cert.timer"
  systemctl daemon-reload
  if [[ -e "$sshd" ]]; then
    rm "$sshd"
    systemctl reload ssh
  fi
  # Home closed the tunnel first; this is for one that hung.
  pkill -KILL -u switch-chat-link && sleep 1
  rm -rf "$lib" "$etc" /var/lib/switch-tv
  local user
  for user in switch-chat switch-chat-link; do
    ! id "$user" >/dev/null 2>&1 || userdel "$user"
  done
  echo "the chat gateway is gone; its packages stay installed, and the kernel limits until a reboot"
}

case "${1:-}" in
  deploy | status | uninstall) "$1" ;;
  *) die "usage: setup.sh deploy | status | uninstall" ;;
esac
