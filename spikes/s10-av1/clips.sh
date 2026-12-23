#!/usr/bin/env bash
# Downloads the spike's test clips and scales them to the size of each rung.
# Usage: clips.sh <directory>     (about 7 GB)
#
# game, game2: ten seconds of GTA V and CS:GO at 1080p60, from Xiph's set of
#   game recordings. talk: "FourPeople", a 720p60 video conference.
# screen: "Wikipedia", a 1080p30 capture of scrolling text (4.3 s, CC0).
set -euo pipefail
dir=$1
mkdir -p "$dir"
cd "$dir"
base=https://media.xiph.org/video

# The recordings are 11 GB each. A 1080p y4m frame is 3110406 bytes after a
# 45-byte header, so 600 frames from the 20th second can be fetched alone.
frame=3110406
from=$((45 + 1200 * frame))
to=$((from + 600 * frame - 1))
for pair in game:GTAV game2:CSGO; do
  url=$base/derf/twitch/y4m/${pair#*:}.y4m
  [[ -s ${pair%:*}.y4m ]] || {
    curl -fsS -r 0-44 "$url"
    curl -fsS -r "$from-$to" "$url"
  } >"${pair%:*}.y4m"
done
[[ -s talk.y4m ]] || curl -fsS "$base/derf/y4m/FourPeople_1280x720_60.y4m" -o talk.y4m
[[ -s screen.y4m ]] || curl -fsS "$base/aomctc/test_set/b2_scc/Wikipedia_1920x1080p30.y4m" -o screen.y4m

for clip in game game2 talk screen; do
  for size in 1920x1080 1280x720 854x480 640x360; do
    [[ $clip-$size != talk-1920x1080 ]] || continue
    ffmpeg -v error -y -i "$clip.y4m" -t 10 -vf "scale=${size/x/:}:flags=bicubic" \
      -pix_fmt yuv420p "$clip-${size#*x}.y4m"
  done
done
