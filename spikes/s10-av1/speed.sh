#!/usr/bin/env bash
# Time to encode one frame of one rung, at a live pace, and the CPU it takes: the
# transcoder's own encoders, H.264 on the iGPU and AV1 in software.
#
# Usage: speed.sh <clips dir>
# Environment: ENCODE_PRESETS, moq-video's example built with --features vaapi,svt-av1;
# SVT_LIBS, folders holding other libSvtAv1Enc builds to compare, colon-separated.
set -euo pipefail

clips="$1"
seconds=5
export SVT_LOG=1 KEYFRAME_SECONDS=1
work="$(mktemp -d -p "$clips")"
trap 'rm -rf "$work"' EXIT

echo "load $(cut -d' ' -f1-3 /proc/loadavg), $(date -u +%FT%RZ)"
echo -e "library\trung\tencoder\tp50 ms\tp95 ms\tmax ms\tburst fps\tcpu ms/frame\tkbps"
# rung <height> <width> <H.264 bit/s> <AV1 bit/s>
rung() {
  local yuv="$work/$1.yuv" size="$2x$1"
  "${FFMPEG:-ffmpeg}" -v error -i "$clips/game-$1.y4m" -frames:v $((60 * seconds)) -f rawvideo "$yuv"
  run gpu "$3" vaapi h264 low-latency
  local lib
  for lib in "" ${SVT_LIBS//:/ }; do
    LD_LIBRARY_PATH="$lib" run "${lib:-system}" "$4" svt-av1 av1 low-latency
    LD_LIBRARY_PATH="$lib" run "${lib:-system}" "$4" svt-av1 av1 balanced
  done
  rm -f "$yuv"*
}
run() {
  local lib="$1" rate="$2"
  shift 2
  "$ENCODE_PRESETS" "$yuv" "$size" 60 "$rate" "$@" 2>/dev/null | tail -n 1 |
    awk -F'\t' -v OFS='\t' -v lib="${lib##*/}" -v rung="$size" '{print lib, rung, $2 " " $1, $3, $4, $5, $6, $7, $10}'
  rm -f "$yuv".*
}
rung 1080 1920 6000000 4000000
rung 720 1280 3500000 2200000
rung 480 854 1500000 900000
rung 360 640 800000 500000
echo "load $(cut -d' ' -f1-3 /proc/loadavg)"
