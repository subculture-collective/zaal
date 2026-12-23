#!/usr/bin/env bash
# Puts the pinned lego, which gets the relays' certificates, at <file> unless it is there.
#
#   deploy/relay/lego.sh <file>
set -euo pipefail

version=5.7.0
sha=ffc7f0d75810a70affffb10fc20a8db4d6dd4917f8f88cda9b54fb08c82a1967

if [[ -x "$1" && "$("$1" --version)" == *"$version"* ]]; then
  exit 0
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/lego.tar.gz" \
  "https://github.com/go-acme/lego/releases/download/v$version/lego_v${version}_linux_amd64.tar.gz"
echo "$sha  $tmp/lego.tar.gz" | sha256sum -c --quiet
tar -xzf "$tmp/lego.tar.gz" -C "$tmp" lego
install -m 755 "$tmp/lego" "$1"
