#!/usr/bin/env bash
# The part of remote.sh that runs on the relay's server, as root:
#
#   setup.sh deploy       installs or upgrades from the files beside it
#   setup.sh status
#   setup.sh uninstall
#
# deploy can run again at any time. It restarts only what changed.
set -euo pipefail

lib=/usr/local/lib/switch-tv/bin
etc=/etc/switch-tv
acme=/var/lib/switch-tv/acme
units=/etc/systemd/system

die() {
  echo "setup.sh: $*" >&2
  exit 1
}
[[ $EUID -eq 0 ]] || die "needs root"
# The production server keeps its keys and services in the same folders.
[[ ! -e "$etc/relay-auth/signing.jwk" ]] ||
  die "this server has the signing key, so it is the home relay's; nothing was changed"

# health: prints ok, or why the relay cannot serve viewers.
health() {
  # shellcheck disable=SC1091
  (
    source "$etc/relay.env"
    runuser -u switch-relay -- "$lib/relayhealth" -once \
      -host "$RELAY_HOST" -home "$RELAY_HOME" -origin-health "$RELAY_ORIGIN_HEALTH" 2>&1
  )
}

# credential_until: when the link credential expires, in Unix seconds, or 0 without one.
credential_until() {
  local claims
  # The middle part of the token, which is base64url without padding.
  claims="$(cut -d. -f2 "$etc/relay-auth/peer.jwt" 2>/dev/null | tr '_-' '/+')"
  while ((${#claims} % 4)); do claims+="="; done
  claims="$(base64 -d <<<"$claims" | grep -oE '"exp": *[0-9]+' | tr -dc 0-9)" || true
  echo "${claims:-0}"
}

deploy() {
  local here
  here="$(cd "$(dirname "$0")" && pwd)"

  # Before anything changes: do these binaries run here at all?
  [[ "$(uname -m)" == x86_64 ]] || die "the binaries are for x86_64, and this is $(uname -m)"
  for name in moq-relay moq lego; do
    "$here/bin/$name" --version >/dev/null ||
      die "$name does not run here: it needs the C library of Debian 13 or a later one"
  done
  if ! command -v nft >/dev/null || [[ ! -e /etc/ssl/certs/ca-certificates.crt ]]; then
    apt-get -qq update
    DEBIAN_FRONTEND=noninteractive apt-get -qq install -y nftables ca-certificates >/dev/null
  fi

  id switch-relay >/dev/null 2>&1 ||
    useradd --system --no-create-home --home-dir /var/lib/switch-tv --shell /usr/sbin/nologin switch-relay
  install -d -m 755 "$lib" "$etc"
  install -d -m 750 -o root -g switch-relay "$etc/relay-auth"
  install -d -m 750 -o switch-relay -g switch-relay /var/lib/switch-tv "$acme"

  # put <mode> <file> <destination> <unit>...: installs a file, and notes the units that have
  # to restart if it is not what was there.
  local -A stale=()
  put() {
    local mode="$1" from="$2" to="$3" unit
    shift 3
    cmp -s "$from" "$to" && return
    install -m "$mode" -o root -g switch-relay "$from" "$to.new"
    mv "$to.new" "$to"
    for unit in "$@"; do stale[$unit]=1; done
  }
  local relay=switch-tv-relay auth=switch-tv-relay-auth check=switch-tv-relay-health
  put 755 "$here/bin/moq-relay" "$lib/moq-relay" "$relay"
  put 755 "$here/bin/moq" "$lib/moq" "$auth"
  put 755 "$here/bin/relayhealth" "$lib/relayhealth" "$check"
  put 755 "$here/bin/lego" "$lib/lego"
  put 644 "$here/relay.toml" "$etc/relay.toml" "$relay"
  put 644 "$here/relay.env" "$etc/relay.env" "$check"
  put 640 "$here/public.jwk" "$etc/relay-auth/public.jwk" "$auth" "$auth-key"
  # The relay reads a new credential by itself, but it replaces the link to home and viewers
  # rejoin. So keep one that the same key signed until half of its year is over.
  if [[ -n "${stale[$auth-key]:-}" ]] || (($(credential_until) < $(date +%s) + 182 * 86400)); then
    put 640 "$here/peer.jwt" "$etc/relay-auth/peer.jwt"
  fi
  if [[ ! -e "$etc/relay-auth/reset.key" ]]; then
    (umask 077 && od -An -tx1 -N32 /dev/urandom | tr -d ' \n' >"$here/reset.key")
    put 640 "$here/reset.key" "$etc/relay-auth/reset.key"
  fi

  # The port this SSH connection came in on stays open.
  local ssh_port="${SSH_CONNECTION##* }"
  [[ "$ssh_port" =~ ^[0-9]+$ ]] || die "run this through SSH, so the firewall leaves its port open"
  sed -i "s/{SSH_PORT}/$ssh_port/" "$here/relay.nft"
  put 644 "$here/relay.nft" "$etc/relay.nft" switch-tv-relay-firewall
  local unit
  for unit in "$here"/*.service "$here"/*.timer; do
    unit="${unit##*/}"
    put 644 "$here/$unit" "$units/$unit" "${unit%.service}"
  done
  # 8 MiB UDP buffers, as moq-relay asks for.
  printf 'net.core.rmem_max = 8388608\nnet.core.wmem_max = 8388608\n' >/etc/sysctl.d/60-moq.conf
  sysctl -q --load /etc/sysctl.d/60-moq.conf
  systemctl daemon-reload

  systemctl enable --quiet switch-tv-relay-firewall
  if [[ -n "${stale[switch-tv-relay-firewall]:-}" ]]; then
    systemctl restart switch-tv-relay-firewall
  fi

  # shellcheck disable=SC1091
  source "$etc/relay.env"
  if [[ ! -e "$acme/certificates/$RELAY_HOST.crt" ]] && ! systemctl start switch-tv-relay-cert; then
    journalctl -u switch-tv-relay-cert -n 15 --no-pager -o cat >&2
    die "no certificate. $RELAY_HOST has to resolve to this server, and port 80 to be open; then run this again"
  fi
  systemctl enable --quiet --now switch-tv-relay-cert.timer
  # The auth server before the relay that asks it.
  for unit in "$auth" "$relay" "$check"; do
    systemctl enable --quiet "$unit"
    if [[ -n "${stale[$unit]:-}" ]]; then
      echo "restarting $unit"
      systemctl restart "$unit"
    else
      systemctl start "$unit"
    fi
  done

  local said
  for _ in $(seq 30); do
    if said="$(health)"; then
      status
      return
    fi
    sleep 1
  done
  status
  die "installed, but not healthy after 30 s: $(tail -n 1 <<<"$said")"
}

status() {
  [[ -e "$etc/relay.env" ]] || die "no relay is installed here"
  # shellcheck disable=SC1091
  source "$etc/relay.env"
  local unit
  for unit in switch-tv-relay{-firewall,-auth,,-health}.service switch-tv-relay-cert.timer; do
    printf '%-34s %s\n' "$unit" "$(systemctl is-active "$unit" || true)"
  done
  printf '%-34s %s\n' "moq-relay" "$("$lib/moq-relay" --version), sha256 $(sha256sum "$lib/moq-relay" | cut -c1-12)"
  printf '%-34s %s\n' "certificate until" \
    "$(openssl x509 -noout -enddate -in "$acme/certificates/$RELAY_HOST.crt" | cut -d= -f2)"
  printf '%-34s %s\n' "link credential until" "$(date -u -d "@$(credential_until)")"
  printf '%-34s %s\n' "health" "$(health | tail -n 1)"
}

uninstall() {
  systemctl disable --quiet --now switch-tv-relay-cert.timer \
    switch-tv-relay{-health,,-auth,-firewall}.service 2>/dev/null || true
  # A relay that a restart left draining is outside the unit.
  pkill -u switch-relay || true
  rm -f "$units"/switch-tv-relay{,-auth,-cert,-health,-firewall}.service \
    "$units/switch-tv-relay-cert.timer" /etc/sysctl.d/60-moq.conf
  systemctl daemon-reload
  rm -rf /usr/local/lib/switch-tv "$etc" /var/lib/switch-tv
  ! id switch-relay >/dev/null 2>&1 || userdel switch-relay
  echo "the relay is gone; nftables and ca-certificates stay installed"
}

case "${1:-}" in
  deploy | status | uninstall) "$1" ;;
  *) die "usage: setup.sh deploy | status | uninstall" ;;
esac
