#!/usr/bin/env bash
# How many streams' AV1 ladders (720p60, 480p60 and 360p60) one machine encodes in
# real time, each beside the same stream's H.264 ladder on the iGPU. Every ladder is
# an ffmpeg reading its clip at a live pace; it keeps up when its speed stays at 1.
#
# Usage: ladders.sh <clips dir> <preset> <counts…>
# Environment: FFMPEG, an ffmpeg with libsvtav1 and h264_vaapi; SVT, more SVT-AV1
# parameters; H264=0 to leave the iGPU out.
set -euo pipefail

clips="$1" preset="$2"
shift 2
ffmpeg="${FFMPEG:-ffmpeg}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
scale='[0:v]split=3[a][b][c];[b]scale=854:480[d];[c]scale=640:360[e]'
upload='format=nv12,hwupload'
gpu="[0:v]$upload,split=3[a][b][c];[b]scale_vaapi=854:480[d];[c]scale_vaapi=640:360[e]"
common=(-hide_banner -nostdin -re -stream_loop 1)

echo -e "ladders\tH.264 beside\tslowest AV1\tslowest H.264\tcores (AV1)\tload before"
for count in "$@"; do
  load="$(cut -d' ' -f1 /proc/loadavg)"
  pids=()
  for ((i = 0; i < count; i++)); do
    clip="$clips/$([[ $((i % 2)) == 0 ]] && echo game || echo talk)-720.y4m"
    out() { echo -map "[$1]" -c:v libsvtav1 -preset "$preset" -b:v "$2" -g 60 -svtav1-params "pred-struct=1:rc=2${SVT:+:$SVT}" -f null -; }
    # shellcheck disable=SC2046 # one word per argument
    "$ffmpeg" "${common[@]}" -benchmark -i "$clip" -filter_complex "$scale" \
      $(out a 2200k) $(out d 900k) $(out e 500k) >/dev/null 2>"$work/av1.$i" &
    pids+=($!)
    if [[ "${H264:-1}" == 1 ]]; then
      h264() { echo -map "[$1]" -c:v h264_vaapi -bf 0 -b:v "$2" -g 60 -f null -; }
      # shellcheck disable=SC2046
      "$ffmpeg" "${common[@]}" -vaapi_device /dev/dri/renderD128 -i "$clip" -filter_complex "$gpu" \
        $(h264 a 3500k) $(h264 d 1500k) $(h264 e 800k) >/dev/null 2>"$work/h264.$i" &
      pids+=($!)
    fi
  done
  wait "${pids[@]}"
  # The last speed each ffmpeg reported, and the lowest of those.
  slowest() {
    local log
    for log in "$work/$1".*; do
      [[ -e "$log" ]] && tr '\r' '\n' <"$log" | awk -F'speed= *' '/speed=/{v=$2+0} END{print v}'
    done | sort -n | head -n 1
  }
  cores="$(cat "$work"/av1.* | awk -F'[= s]+' '/bench: utime/{u+=$3+$5; r=$7} END{printf "%.1f", u/r}')"
  echo -e "$count\t${H264:-1}\t$(slowest av1)\t$(slowest h264)\t$cores\t$load"
  rm -f "$work"/*
done
