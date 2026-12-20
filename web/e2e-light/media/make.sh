#!/usr/bin/env bash
# Rebuilds the synthetic recording the light browser tests play: 12 s of test pattern and tone as
# the server serves a recording (control/vod), H.264 and AAC in fMP4 with the sound apart.
# The output is checked in, so tests need no ffmpeg. Run this only to change the recording.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf video audio
mkdir video audio

common=(-nostdin -v error -y)
hls=(-map_metadata -1 -fflags +bitexact -flags +bitexact
  -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_type fmp4
  -hls_fmp4_init_filename init.mp4 -hls_segment_filename "%d.m4s")

(cd video && ffmpeg "${common[@]}" -f lavfi -i testsrc2=size=320x180:rate=15:duration=12 \
  -c:v libx264 -profile:v baseline -level 3.0 -pix_fmt yuv420p -preset veryslow -b:v 60k \
  -g 30 -keyint_min 30 -sc_threshold 0 "${hls[@]}" index.m3u8)
(cd audio && ffmpeg "${common[@]}" -f lavfi -i sine=frequency=330:sample_rate=48000:duration=12 \
  -c:a aac -b:a 32k -ac 1 "${hls[@]}" index.m3u8)

# The codec strings ffmpeg writes here: baseline level 3.0 and AAC-LC.
cat > index.m3u8 <<'PLAYLIST'
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",DEFAULT=YES,AUTOSELECT=YES,URI="audio/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=100000,CODECS="avc1.42c01e,mp4a.40.2",RESOLUTION=320x180,NAME="source",AUDIO="audio"
video/index.m3u8
PLAYLIST
