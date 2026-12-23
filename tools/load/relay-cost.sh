#!/usr/bin/env bash
# What a running relay costs: samples its processor time and the bytes it sends, once a
# second, and prints Gbit/s for each thread it kept busy. Run it on the relay's machine,
# beside `make load-fleet`, during the measured part of that run. It needs only bash, awk,
# curl and ss, so a rented server has everything. README.md, "What a relay carries".
#
# Usage: relay-cost.sh <relay's UDP port> <its metrics URL> <seconds> [samples.tsv]
#
# The processor time is the process's own (/proc/<pid>/stat), so other work on the machine
# changes the result only by slowing the relay's threads, not by being counted. What the
# kernel does for it outside the process is not in it: `softirq` is the whole machine's,
# to judge that by.
set -euo pipefail

port="$1" metrics="$2" seconds="$3" samples="${4:-/dev/null}"
pid="$(ss -Hlunp "sport = :$port" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)" || true
[[ -n "$pid" ]] || { echo "relay-cost: nothing of yours listens on UDP $port" >&2; exit 1; }
ticks="$(getconf CLK_TCK)"

# Unix time, the relay's CPU seconds, payload bytes sent, the machine's softirq CPU seconds,
# the relay's memory in MB, load average.
sample() {
  local stat sent
  stat="$(<"/proc/$pid/stat")"
  # After the name, which may hold spaces, the user and system time are fields 12 and 13.
  read -r -a stat <<<"${stat##*) }"
  sent="$(curl -fsS "$metrics" | awk '/^moq_relay_bytes_total\{.*role="publisher"/ { n += $NF } END { printf "%.0f", n }')"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(date +%s.%N)" \
    "$(awk -v t="$((stat[11] + stat[12]))" -v hz="$ticks" 'BEGIN { print t / hz }')" "$sent" \
    "$(awk -v hz="$ticks" '/^cpu / { print $8 / hz }' /proc/stat)" \
    "$(awk '/^VmRSS/ { print $2 / 1024 }' "/proc/$pid/status")" \
    "$(cut -d' ' -f1 /proc/loadavg)"
}

rows="$(for ((i = 0; i <= seconds; i++)); do sample; ((i == seconds)) || sleep 1; done)"
printf 'time\tcpu_s\tsent_bytes\tsoftirq_s\trss_mb\tload\n%s\n' "$rows" >"$samples"
awk -F'\t' '
  NR == 1 { t = $1; c = $2; b = $3; s = $4; l = $6 }
  { T = $1; C = $2; B = $3; S = $4; m = $5; L = $6 }
  END {
    threads = (C - c) / (T - t); gbps = (B - b) * 8 / 1e9 / (T - t)
    printf "%.0f s: %.3f Gbit/s of media sent, %.2f threads busy, %.3f Gbit/s a thread; %.0f MB; softirq on the machine %.2f threads; load average %s to %s\n",
      T - t, gbps, threads, threads ? gbps / threads : 0, m, (S - s) / (T - t), l, L
  }' <<<"$rows"
