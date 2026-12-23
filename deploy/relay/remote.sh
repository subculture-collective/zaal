#!/usr/bin/env bash
# Turns a fresh Debian 13 server into a relay of the tree in tree.json, or upgrades it
# (README.md, "A relay on a remote server"). Run on the server that has the home relay's
# signing key, from the repository root, as a user who can use sudo:
#
#   deploy/relay/remote.sh deploy <tree.json> <relay id> [<ssh arguments>]
#   deploy/relay/remote.sh status <tree.json> <relay id> [<ssh arguments>]
#   deploy/relay/remote.sh uninstall <tree.json> <relay id> [<ssh arguments>]
#
# The SSH arguments default to root@<the relay's host>.
#
# The server gets the public half of the signing key, a credential that lets it watch
# everything at home and publish nothing, and no other secret. They travel over SSH's
# standard input, so they are on no command line.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
signing_key="${RELAY_SIGNING_KEY:-/etc/switch-tv/relay-auth/signing.jwk}"
public_key="${RELAY_PUBLIC_KEY:-/etc/switch-tv/relay-auth/public.jwk}"
# How long the relay's credential lasts. Every deploy sends a new one, which setup.sh takes
# once half of the old one's time is over.
credential_ttl=8760h

[[ "${1:-}" =~ ^(deploy|status|uninstall)$ && $# -ge 3 ]] || {
  echo "usage: remote.sh deploy|status|uninstall <tree.json> <relay id> [<ssh arguments>]" >&2
  exit 1
}
command="$1" tree="$2" id="$3"
shift 3

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
node "$here/tree.mjs" "$tree" env "$id" >"$tmp/relay.env"
if [[ $# -eq 0 ]]; then
  set -- "root@$(sed -n 's/^RELAY_HOST=//p' "$tmp/relay.env")"
fi

if [[ "$command" != deploy ]]; then
  ssh "$@" bash -s -- "$command" <"$here/remote/setup.sh"
  exit
fi

"$root/scripts/install-moq.sh"
"$here/lego.sh" "$root/.tools/bin/lego"
(cd "$root/control" && CGO_ENABLED=0 go build -trimpath -o ../.tools/bin/relayhealth ./cmd/relayhealth)

# key <file> <command>...: runs a command that reads a key, with sudo if this user cannot.
key() {
  local file="$1"
  shift
  if [[ -r "$file" ]]; then "$@"; else sudo "$@"; fi
}
mkdir "$tmp/bin"
cp "$root"/.tools/bin/{moq,moq-relay,lego,relayhealth} "$tmp/bin/"
cp "$here"/remote/* "$here/switch-tv-relay-auth.service" "$tmp/"
node "$here/tree.mjs" "$tree" config "$id" >"$tmp/relay.toml"
key "$public_key" cat "$public_key" >"$tmp/home.jwk"
node "$here/tree.mjs" "$tmp/home.jwk" key >"$tmp/public.jwk"
rm "$tmp/home.jwk"
key "$signing_key" "$root/.tools/bin/moq" auth sign --key "$signing_key" \
  --subscribe "" --ttl "$credential_ttl" >"$tmp/peer.jwt"

echo "remote.sh: sending $id to its server"
tar -C "$tmp" --owner=0 --group=0 -cz . | ssh "$@" '
  set -e
  umask 077
  dir="$(mktemp -d)"
  trap "rm -rf \"$dir\"" EXIT
  tar -C "$dir" -xmz
  bash "$dir/setup.sh" deploy'
