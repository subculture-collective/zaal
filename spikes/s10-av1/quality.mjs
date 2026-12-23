// How many bits AV1 saves at equal quality: encodes each clip at each rung's
// size with the transcoder's own H.264 encoder at the ladder's bitrate, and with
// SVT-AV1 at several bitrates, scores all of them with VMAF, and interpolates
// the AV1 bitrate that scores what the H.264 rung does.
//
// Usage: node quality.mjs <clips dir> <results.json>
// Environment: FFMPEG, an ffmpeg with libsvtav1 and libvmaf; ENCODE_PRESETS,
// moq-video's example (cargo build --release -p moq-video --features vaapi
// --example encode-presets); AV1, "<preset>:<SVT-AV1 parameters>" to test. The
// example needs KEYFRAME_SECONDS, which the patch for #91 adds.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The ladder's keyframes follow the source's, one a second. Both encoders get that.
process.env.KEYFRAME_SECONDS = "1";
const [dir, out] = process.argv.slice(2);
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const [preset, params] = (process.env.AV1 ?? "10:pred-struct=1:rc=2:rtc=1:max-intra-bitrate-pct=1000").split(/:(.*)/s);
const clips = { game: 60, game2: 60, talk: 60, screen: 30 };
const rungs = [
  { size: "1280x720", h264: 3_500_000, av1: [500, 1000, 1500, 2000, 2500, 3000, 3500] },
  { size: "854x480", h264: 1_500_000, av1: [250, 500, 750, 1000, 1250, 1500] },
  { size: "640x360", h264: 800_000, av1: [150, 300, 450, 600, 750] },
];

function run(command, args) {
  const child = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (child.status !== 0) throw new Error(`${command} ${args.join(" ")}\n${child.stderr}`);
  return child.stdout;
}

/** VMAF of `file` against the clip it was made from, mean and 5th percentile of its frames. */
function vmaf(file, clip, fps) {
  const log = `${file}.json`;
  const same = "setpts=N/TB/" + fps;
  run(ffmpeg, [
    ..."-v error -r".split(" "), String(fps), "-i", file, "-r", String(fps), "-i", clip,
    "-lavfi", `[0:v]${same}[a];[1:v]${same}[b];[a][b]libvmaf=n_threads=3:log_fmt=json:log_path=${log}`,
    "-f", "null", "-",
  ]);
  const { frames } = JSON.parse(readFileSync(log, "utf8"));
  rmSync(log);
  const scores = frames.map((frame) => frame.metrics.vmaf).sort((a, b) => a - b);
  return {
    vmaf: round(scores.reduce((a, b) => a + b, 0) / scores.length),
    vmaf5: round(scores[Math.floor(scores.length * 0.05)]),
    frames: scores.length,
  };
}

const round = (value) => Math.round(value * 10) / 10;

/** The bitrate at which AV1 scores `target`, interpolated over log(bitrate). */
function matching(points, target) {
  for (let i = 1; i < points.length; i++) {
    const [low, high] = [points[i - 1], points[i]];
    if (low.vmaf <= target && target <= high.vmaf && high.vmaf > low.vmaf) {
      const share = (target - low.vmaf) / (high.vmaf - low.vmaf);
      return Math.round(low.kbps * (high.kbps / low.kbps) ** share);
    }
  }
  return undefined;
}

const results = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
for (const [clip, fps] of Object.entries(clips)) {
  for (const rung of rungs) {
    const height = rung.size.split("x")[1];
    const y4m = join(dir, `${clip}-${height}.y4m`);
    const key = `${clip} ${height}p${fps}`;
    results[key] ??= {};
    if (!results[key].h264) {
      const yuv = `${out}.${clip}-${height}.yuv`;
      run(ffmpeg, ["-v", "error", "-y", "-i", y4m, "-f", "rawvideo", yuv]);
      const table = run(process.env.ENCODE_PRESETS, [
        yuv, rung.size, String(fps), String(rung.h264), "vaapi", "h264", "low-latency",
      ]);
      const cells = table.trim().split("\n").at(-1).split("\t");
      const file = `${yuv}.vaapi-h264-low-latency.h264`;
      results[key].h264 = {
        target: rung.h264 / 1000,
        kbps: Number(cells[9]),
        msPerFrame: Number(cells[2]),
        ...vmaf(file, y4m, fps),
      };
      for (const made of [yuv, file, `${file}.yuv`]) rmSync(made);
    }
    // A run that stopped goes on where it was.
    if (results[key][`${preset}:${params}`]) continue;
    const points = [];
    for (const kbps of rung.av1) {
      const file = `${out}.${clip}-${height}.ivf`;
      run(ffmpeg, [
        ..."-v error -y -i".split(" "), y4m, "-c:v", "libsvtav1", "-preset", preset,
        "-b:v", `${kbps}k`, "-g", String(fps), "-svtav1-params", params, file,
      ]);
      const score = vmaf(file, y4m, fps);
      const seconds = score.frames / fps;
      points.push({ target: kbps, kbps: Math.round((statSync(file).size * 8) / seconds / 1000), ...score });
      rmSync(file);
    }
    const { h264 } = results[key];
    const equal = matching(points, h264.vmaf);
    const saved = equal && Math.round((1 - equal / h264.kbps) * 100);
    results[key][`${preset}:${params}`] = { points, equal, saved };
    writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
    console.log(
      `${key}: H.264 ${h264.kbps} kbps VMAF ${h264.vmaf}; AV1 ${equal ?? "outside the range"} kbps (${saved ?? "?"}% less)`,
    );
  }
}
