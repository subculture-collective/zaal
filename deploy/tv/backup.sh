#!/usr/bin/env bash
# Nightly backup of what Zaal cannot rebuild: its database, and /etc/switch-tv with
# every setting and secret. Each is a file of its own, encrypted to the
# recovery key, kept for 14 nights here and on a second server. Recordings stay in R2, and
# playback statistics (qoe_events) grow with viewers, so neither is copied.
# Run as root by switch-tv-backup.service. README.md has the restore.
set -euo pipefail
umask 077

# shellcheck disable=SC1091
source /etc/switch-tv/site.env
here="${BACKUP_DIR:?}"
there="${BACKUP_REMOTE_DIR:?}"
keep=14
recipient="$(sed -n 's/^Public key: *//p' "${BACKUP_RECIPIENT_FILE:?}")"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

# The second server knows BACKUP_SSH_USER's SSH key, not root's.
remote() {
  runuser -u "${BACKUP_SSH_USER:?}" -- ssh -o BatchMode=yes -o ControlMaster=no -o ControlPath=none "${BACKUP_SSH_HOST:?}" "$@"
}

# save <kind> <suffix>: encrypts stdin as today's <kind>, copies it to the second server, checks
# the copy and drops the oldest.
save() {
  local name="zaal-$1-$stamp.$2.age" dir="$here/$1" sum copy
  mkdir -p "$dir"
  age -r "$recipient" -o "$dir/.$name.partial"
  mv "$dir/.$name.partial" "$dir/$name"
  sum="$(sha256sum <"$dir/$name")"
  copy="$(remote "umask 077 && mkdir -p $there/$1 && cd $there/$1 && cat >.$name.partial &&
    mv .$name.partial $name && sha256sum <$name" <"$dir/$name")"
  [[ "$copy" == "$sum" ]] || { echo "backup.sh: $name differs on the second server" >&2; exit 1; }
  (cd "$dir" && ls -1 zaal-"$1"-*.age | head -n "-$keep" | xargs -r rm -f --)
  remote "cd $there/$1 && ls -1 zaal-$1-*.age | head -n -$keep | xargs -r rm -f --" </dev/null
  echo "backup.sh: $name, $(stat -c %s "$dir/$name") bytes"
}

# /tmp is the unit's own, in memory, so the plain copies never reach a disk.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Private address observations must expire without leaving a backup copy.
runuser -u postgres -- pg_dump -Fc --exclude-table-data=qoe_events --exclude-table-data=address_observations --exclude-table-data=evasion_decisions --exclude-table-data=ip_bans switchtv >"$work/db"
pg_restore --list "$work/db" | grep -c 'TABLE DATA public users ' >/dev/null
save db dump <"$work/db"

tar --zstd -C /etc -cf "$work/config" switch-tv
tar --zstd -tf "$work/config" | grep -c '^switch-tv/control/two-factor-key$' >/dev/null
save config tar.zst <"$work/config"
