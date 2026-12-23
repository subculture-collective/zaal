# Spike S10: which GPUs and browsers can carry AV1 rungs

Issue #73 (K1). Run on 2026-12-23 on the production server, on loopback.

Question: which encoders make AV1 in real time through `moq transcode` or ffmpeg, how many ladders can each sustain, and which viewers can decode the result?

**Status: decided. Add AV1 rungs (#91), encoded in software by SVT-AV1, off by default.**

- **No GPU we have encodes AV1.** The production server's CPU does: a 720p, 480p and 360p AV1 ladder at 60 fps takes about 1.2 cores with SVT-AV1 4.3, or 2.4 with the 2.3 in Debian 13.
- **It saves about 40% at equal quality** on game footage and faces, and little or nothing on small text at the preset that is this cheap.
- **It adds about 4 ms to a frame at the median** and 7 to 11 ms at the 95th percentile, through the transcoder with SVT-AV1 2.3. On screen that was at most two frames at 30 fps.
- **Give it only to browsers with a hardware decoder.** Nearly every browser but Safari decodes AV1, but mostly in software, which costs a phone or an old laptop more than the smaller stream saves.
- **Keep it off until a stream has an audience that pays for it.** The CPU cost is per stream and the saving is per viewer. A stream with a handful of viewers saves nothing worth 1 to 2 cores.

What would make it on by default: a GPU with an AV1 encoder, such as an RTX 40-series card, or a newer SVT-AV1 than Debian's, and enough viewers on hardware decoders.

## Encoders

| Machine                          | GPU                  | AV1 encode                        | How checked                                                                 |
| -------------------------------- | -------------------- | --------------------------------- | --------------------------------------------------------------------------- |
| Production server                | Radeon iGPU (Ryzen 9 9900X) | **No**; it decodes AV1     | `vainfo` (Mesa 25.0.7), and `av1_vaapi` failed                              |
| Edge server                      | GTX 1080             | **No**, and no AV1 decode         | [NVIDIA's support matrix](https://developer.nvidia.com/video-encode-and-decode-gpu-support-matrix-new), read 2026-12-23: AV1 encode starts with the RTX 40 series |
| A second machine                 | Sandy Bridge iGPU    | **No**                            | Its generation predates AV1                                                 |

In the production server's ffmpeg (7.1.6), `av1_vaapi`, `av1_nvenc` and `av1_qsv` have no hardware to use. `libsvtav1`, `libaom-av1` and `librav1e` run in software. Only SVT-AV1 is built for this speed, so only it was measured.

The pinned `moq transcode` (moq-dev `650aae7`) encodes H.264 and H.265 and no AV1 on any backend. It can already list, relay and export AV1. #91 therefore patches an SVT-AV1 encoder into it, which keeps the rungs in the ladder's own groups and costs one new file and small changes in 22 others. The other route, ffmpeg publishing AV1 as a separate broadcast, would decode the source a second time and lose the alignment of groups across rungs.

## Speed

One frame of the GTA V clip at a time, at a live pace of 60 fps, through the transcoder's own encoders ([speed.sh](speed.sh)). Keyframes every second. "Burst" is how fast it runs unpaced.

| Rung    | Encoder                | Median / p95 / max ms  | Burst fps | CPU ms per frame |
| ------- | ---------------------- | ---------------------- | --------- | ---------------- |
| 1080p60 | H.264, iGPU            | 5.3 / 6.7 / 11.4       | 186       | 2.3              |
|         | AV1, SVT 4.3 preset 10 | 5.0 / 14.6 / 29.4      | 143       | 19.5             |
|         | AV1, SVT 4.3 preset 8  | 10.8 / 26.3 / 75.4     | 75        | 40.0             |
|         | AV1, SVT 2.3 preset 10 | 6.3 / 30.1 / 55.7      | 82        | 36.1             |
|         | AV1, SVT 2.3 preset 8  | 14.7 / 61.5 / 74.9     | **45**    | 76.6             |
| 720p60  | H.264, iGPU            | 2.7 / 3.7 / 5.4        | 328       | 1.3              |
|         | AV1, SVT 4.3 preset 10 | 4.7 / 10.6 / 23.5      | 176       | 11.3             |
|         | AV1, SVT 4.3 preset 8  | 11.0 / 26.3 / 56.5     | 108       | 23.0             |
|         | AV1, SVT 2.3 preset 10 | 9.6 / 49.7 / 94.9      | 85        | 20.9             |
|         | AV1, SVT 2.3 preset 8  | 12.3 / 61.8 / 128.0    | 68        | 40.2             |
| 480p60  | H.264, iGPU            | 1.4 / 1.7 / 2.9        | 712       | 0.2              |
|         | AV1, SVT 4.3 preset 10 | 4.4 / 14.9 / 41.3      | 162       | 6.1              |
|         | AV1, SVT 4.3 preset 8  | 4.3 / 12.5 / 28.1      | 215       | 10.6             |
|         | AV1, SVT 2.3 preset 10 | 4.2 / 15.2 / 42.5      | 181       | 12.0             |
|         | AV1, SVT 2.3 preset 8  | 4.6 / 21.2 / 27.4      | 111       | 20.5             |
| 360p60  | H.264, iGPU            | 1.0 / 1.5 / 3.2        | 848       | 0.1              |
|         | AV1, SVT 4.3 preset 10 | 2.1 / 4.2 / 8.0        | 514       | 3.0              |
|         | AV1, SVT 4.3 preset 8  | 8.2 / 21.3 / 37.3      | 100       | 8.4              |
|         | AV1, SVT 2.3 preset 10 | 3.7 / 11.0 / 20.0      | 274       | 7.4              |
|         | AV1, SVT 2.3 preset 8  | 3.9 / 16.4 / 20.5      | 153       | 13.9             |

- **Three rungs at preset 10 take 1.2 cores with 4.3** (20.5 ms of CPU per source frame, 60 times a second) **and 2.4 with 2.3.**
- Preset 8 costs about twice as much as 10.
- Other jobs were running: the load average rose from 16 to 27 on 24 threads, and the test was held to 12 of them. The tails (p95 and max) are the load's as much as the encoder's.

### How many ladders at once

[ladders.sh](ladders.sh) runs the three AV1 rungs for several streams at a live pace, each beside the same stream's three H.264 rungs on the iGPU, and reports the slowest encode's speed. At 1.0 or more it keeps up. The whole test was held to 12 of the 24 threads, with other jobs running (load average 25 to 47 before each run, but 65 to 76 before 2.3's `lp=1` and before eight ladders with H.264).

| SVT-AV1, preset 10         | 1 ladder | 2 ladders | 4 ladders | 6 ladders | 8 ladders |
| -------------------------- | -------- | --------- | --------- | --------- | --------- |
| 4.3, as it comes           | 1.03     | 1.03      | **0.67**  | 0.47      | 0.35      |
| 4.3, `lp=1`                |          |           | 1.01      | **0.78**  |           |
| 4.3, `lp=2`                |          |           | 1.03      | **0.82**  |           |
| 4.3, `lp=3`                |          |           | **0.85**  | 0.63      |           |
| 2.3 (Debian 13), as it comes | 1.02   | **0.95**  | 0.94      |           |           |
| 2.3, `lp=1`                |          | **0.84**  | 0.60      |           |           |
| 4.3, as it comes, no H.264 beside |   |           | 1.03      | 1.03      | **0.78**  |

- **Half of this machine carries four streams' AV1 rungs beside their H.264 with SVT-AV1 4.3, and one with 2.3**, which fell just short with two and four.
- **The H.264 rungs kept up** (1.02 or more) in every row but one: at eight ladders with 4.3 as it comes they fell to 0.75.
- `lp` is SVT-AV1's level of parallelism. By default it picks threads for the whole machine, for every rung. `lp=2` did better with four and six ladders on 4.3. Encoding one rung alone, in 18 pairs of alternating runs, it cost no more CPU and no clear time per frame.
- A ladder that kept up took 1.6 to 2 cores with 4.3 and 2.6 with 2.3. That is more than the encoders alone (above), because ffmpeg also scales the picture on the CPU.
- One run each, on a shared machine: read these as a lower bound, not a limit. The `lp` runs also had `max-intra-bitrate-pct=1000` (below), which costs no CPU.

### Delay

`latency.mjs` ([its method](../../services/transcode/README.md#added-latency)) ran the ladder with AV1 rungs, patched as #91 will be, on a private relay with a 720p30 test picture, SVT-AV1 2.3 and the player in Chromium. Load average 33 to 43, held to 12 threads.

How long after the source's frame each rung's copy arrives, median / 95th percentile, over about 500 frames:

| Rung | H.264      | AV1         | AV1, with `lp=2` |
| ---- | ---------- | ----------- | ---------------- |
| 720p | not listed | 8 / 21 ms   | 19 / 118 ms      |
| 480p | 4 / 6 ms   | 8 / 17 ms   | 17 / 94 ms       |
| 360p | 4 / 6 ms   | 7 / 13 ms   | 13 / 36 ms       |

H.264 was slower in the `lp=2` run as well (6 / 13 ms), so the machine's load explains part of that difference. How much is `lp` is for #91 to find out before it sets one.

Glass to glass, the clock in the picture against the browser's, over five screenshots of the `lp=2` run (median, and the range):

| Tile | H.264            | AV1              |
| ---- | ---------------- | ---------------- |
| 720p | 99 ms (83–140)   | 152 ms (133–174) |
| 480p | 118 ms (99–140)  | 122 ms (104–174) |
| 360p | 118 ms (99–140)  | 133 ms (118–174) |

- The 720p H.264 tile is the source itself, not a rung.
- **AV1 costs between nothing and two frames at 30 fps.** Every reading is a whole number of frames, 33 ms each, so the medians are coarse.
- A sixth screenshot is left out: something stalled the machine and every tile, the source included, was 250 to 980 ms late.
- Chromium decoded in software here. A hardware decoder's delay was not measured.

## Bandwidth at equal quality

Method ([quality.mjs](quality.mjs)): each clip is scaled to the rung's size and encoded with the transcoder's own H.264 encoder at the ladder's bitrate, then with SVT-AV1 at five to seven bitrates, both with a keyframe every second and no B-frames. Each result is scored against the scaled clip with VMAF (the mean over its frames), and the AV1 bitrate that scores what H.264 did is interpolated. The clips are ten seconds each ([clips.sh](clips.sh)): two game recordings (GTA V and CS:GO, 60 fps), a video conference (60 fps) and a scrolling text page (30 fps, 4.3 s). The encodes and scores shared the machine with other jobs, which does not change them.

| Clip         | Rung | H.264 kbps | VMAF | AV1 kbps for the same, SVT 4.3 preset 10 | Saved | Saved, 4.3 preset 8 | Saved, 2.3 preset 10 |
| ------------ | ---- | ---------- | ---- | ---------------------------------------- | ----- | ------------------- | -------------------- |
| GTA V        | 720p | 3199       | 93.8 | 3180                                     | 1%    | 20%                 | none                 |
|              | 480p | 1432       | 89.0 | 866                                      | 40%   | 50%                 | 39%                  |
|              | 360p | 775        | 86.0 | 450                                      | 42%   | 51%                 | 44%                  |
| CS:GO        | 720p | 3587       | 73.3 | 2173                                     | 39%   | 48%                 | 30%                  |
|              | 480p | 1532       | 68.1 | 950                                      | 38%   | 46%                 | 35%                  |
|              | 360p | 818        | 63.1 | 477                                      | 42%   | 49%                 | 40%                  |
| Conference   | 720p | 3082       | 91.6 | 1719                                     | 44%   | 52%                 | 48%                  |
|              | 480p | 1290       | 88.2 | 713                                      | 45%   | 51%                 | 49%                  |
|              | 360p | 685        | 83.1 | 360                                      | 47%   | 54%                 | 54%                  |
| Text page    | 720p | 2370       | 94.8 | 2255                                     | 5%    | 40%                 | 28%                  |
|              | 480p | 1069       | 94.1 | 1115                                     | −4%   | 31%                 | 14%                  |
|              | 360p | 613        | 92.8 | over 700                                 | none  | 22%                 | 29%                  |

From that, the rungs are 2.2, 0.9 and 0.5 Mbps, about 38% under H.264's 3.5, 1.5 and 0.8. At those rates and SVT 4.3 preset 10, AV1's mean VMAF against H.264's is:

| Clip       | 720p         | 480p         | 360p         |
| ---------- | ------------ | ------------ | ------------ |
| GTA V      | 91.6 to 93.8 | 89.2 to 89.0 | 87.0 to 86.0 |
| CS:GO      | 73.4 to 73.3 | 66.8 to 68.1 | 63.9 to 63.1 |
| Conference | 93.1 to 91.6 | 90.5 to 88.2 | 87.5 to 83.1 |
| Text page  | 94.3 to 94.8 | 91.3 to 94.1 | 88.2 to 92.8 |

- **The mean hides AV1's worst frames.** At the 5th percentile AV1 is behind on CS:GO (55 to 62 at 720p) and on the text page (82 to 91 at 720p, and 47 to 87 at 360p). The conference is the other way round (90 to 84).
- Preset 8 fixes the text page and saves another 6 to 19 points elsewhere, for twice the CPU.
- SVT-AV1's `rtc` mode caps a keyframe at three average frames. With one every second that starved each second's first picture: the conference at 480p and 1 Mbps scored 85 instead of 92. `max-intra-bitrate-pct=1000` lifts the cap at no cost in CPU. A keyframe may then be up to ten average frames' worth, larger than the iGPU's H.264 keyframes, whose buffer is three frames.
- `scm=1` (screen content tools) changed nothing. Preset 9 was close to 10.
- VMAF is not the eye, and these clips are short. Nobody has compared the two by looking.

## Who can decode it

### Browsers, by their users

All read on 2026-12-23.

| Source                                                                                       | Date and population                                                                       | AV1 decode                                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [WebCodecs support dataset](https://webcodecsfundamentals.org/codecs/av01.0.08M.08.html) ([data](https://zenodo.org/records/19187467)) | 2.1 million sessions since January 2026, users of one site                                | **91% of sessions** in WebCodecs: Chrome and Edge 99–100%, Firefox desktop 98–99.9%, Safari 27% on macOS and 33% on iOS. Hardware is not told apart |
| [Can I use](https://caniuse.com/av1)                                                         | Current usage share                                                                       | 81% full support, plus 15% partial (Safari 17 and later, only on devices with a hardware decoder). This is `<video>` and MSE, which hls.js uses   |
| [Steam hardware survey](https://store.steampowered.com/hwsurvey/videocard/)                  | November 2026, PC gamers                                                                  | **In hardware: about 67%** of GPUs, 19% not, 14% unclear (our classification of its GPU list)                                                    |
| [ScientiaMobile](https://www.scientiamobile.com/?p=29961)                                    | Second quarter of 2024, smartphones                                                       | In hardware: 9.8%. Old, and read from a search result, not the page                                                                              |
| [Meta](https://engineering.fb.com/2025/09/24/video-engineering/video-streaming-with-av1-video-codec-mobile-devices-meta-white-paper/) | 2025-09-24                                                                                | Low and mid-tier phones, most of those sold, mostly lack a hardware decoder                                                                       |

**Safari** decodes AV1 only in hardware, since 17.0: ["on devices with hardware decoding support, like iPhone 15 Pro"](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/). So Safari's 27–33% is a hardware share.

So about nine viewers in ten could decode AV1, and hardware decoding covers most gaming PCs and a third of Safari, but a minority of phones. No source gives the hardware share across all browsers. Our own viewers' answer is unknown until the player reports it.

### What browsers say about themselves

Playwright's browsers on the production server, headless, where they decode in software ([decode.mjs](decode.mjs)). A right answer here is "yes, but not in hardware".

| Browser           | `isConfigSupported` | with `prefer-hardware` | `decodingInfo`                                      | MSE |
| ----------------- | ------------------- | ---------------------- | --------------------------------------------------- | --- |
| Chromium 156      | yes                 | no                     | supported, smooth, **not** `powerEfficient`         | yes |
| Firefox 157       | yes                 | **yes**                | supported, smooth, **not** `powerEfficient`         | yes |
| WebKit 27.2       | no                  | no                     | not supported                                       | no  |

- **`prefer-hardware` alone is not a test.** Firefox accepts it with only a software decoder. `powerEfficient` was right in both, so the player asks both.
- Playwright's WebKit for Linux says no to H.264 as well, so it says nothing about Safari.
- No browser with a hardware AV1 decoder was tried. That needs a person at such a machine.

## What this means for #91

1. Patch SVT-AV1 into `moq transcode` as a second codec for a rung, behind a setting that is off.
2. Use preset 10. Move to 8 when there is CPU to spare. Try `lp=2` for more streams at once, but check its delay first.
3. Rungs at 2.2, 0.9 and 0.5 Mbps. No 1080p rung: the source is the 1080p rendition, and at preset 10 a 1080p AV1 rung would cost as much as the other three together.
4. In the player, ask `mediaCapabilities` for `smooth` and `powerEfficient`, and WebCodecs for `prefer-hardware`; anything else gets H.264.
5. MediaMTX cannot take AV1 over SRT, because MPEG-TS cannot carry it. RTMP can: ffmpeg 7.1 sent it to the pinned MediaMTX 1.22.1, and LL-HLS came out with `CODECS="av01…"`. MediaMTX refuses an AV1 stream whose configuration record lacks the sequence header, and `moq export fmp4` leaves it out, so that needs a patch too.
6. Leave AV1 out of recordings, which already hold the H.264 rungs.

## Running it again

```sh
spikes/s10-av1/clips.sh /tmp/clips      # about 7 GB
node spikes/s10-av1/quality.mjs /tmp/clips quality.json
spikes/s10-av1/speed.sh /tmp/clips
spikes/s10-av1/ladders.sh /tmp/clips 10 1 2 4 6 8
cd web && node ../spikes/s10-av1/decode.mjs
```

`quality.mjs` and `speed.sh` need moq-video's `encode-presets` example built with #91's patch, which gives it AV1 and `KEYFRAME_SECONDS`:

```sh
cd .tools/src/moq
cargo build --release -p moq-video --features vaapi,svt-av1 --example encode-presets
```

`ENCODE_PRESETS` names the binary, and `FFMPEG` an ffmpeg with libsvtav1, and with libvmaf for `quality.mjs`. SVT-AV1 4.3 came with ffmpeg 8.1. The delay figures come from `services/transcode/latency.mjs`, with #91's fixes to it. The iGPU is shared with the live transcoder, so check that nobody is live first.
