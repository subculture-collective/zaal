#!/usr/bin/env bash
# Prints a deploy file with this server's own settings filled in:
#
#   deploy/render.sh deploy/tv/switch-tv-control.service
#
# @NAME@ in the file stands for NAME in /etc/switch-tv/site.env, or in the file
# SITE_ENV names. site.env.example here lists the names. Fails, and prints nothing,
# when one is not set. The install scripts use this for every file they install.
set -euo pipefail

site_env="${SITE_ENV:-/etc/switch-tv/site.env}"
[[ -r "$site_env" ]] || {
  echo "render.sh: $site_env is missing; copy deploy/site.env.example there and fill it in" >&2
  exit 1
}
text="$(cat "$1")"
# shellcheck disable=SC1090
source "$site_env"
for name in $(grep -oE '@[A-Z][A-Z_]*@' <<<"$text" | tr -d @ | sort -u); do
  [[ -n "${!name:-}" ]] || {
    echo "render.sh: $1 needs $name; set it in $site_env" >&2
    exit 1
  }
  text="${text//@$name@/${!name}}"
done
printf '%s\n' "$text"
