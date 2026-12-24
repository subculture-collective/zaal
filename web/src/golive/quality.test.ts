import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bitrates,
  DEFAULT_QUALITY,
  HEIGHTS,
  pictureSize,
  qualityHint,
  RATES,
  rememberChoices,
  rememberedChoices,
  steps,
  usualBitrate,
} from "./quality.ts";

test("the default is 720p, 30 fps at 2.5 Mbit/s, and is one of the choices", () => {
  assert.deepEqual(DEFAULT_QUALITY, { height: 720, fps: 30, kbps: 2500 });
  assert.ok(bitrates(720, 30).includes(usualBitrate(720, 30)));
});

test("every step asks for less than the one before, and keeps the frame rate", () => {
  for (const height of HEIGHTS)
    for (const fps of RATES)
      for (const kbps of bitrates(height, fps)) {
        const all = steps({ height, fps, kbps });
        assert.deepEqual(all[0], { height, fps, kbps });
        assert.equal(all.at(-1)?.height, 360);
        for (let i = 1; i < all.length; i++) {
          assert.ok(all[i].kbps < all[i - 1].kbps, `${height}p${fps} ${kbps}: step ${i}`);
          assert.ok(all[i].height <= all[i - 1].height);
          assert.equal(all[i].fps, fps);
        }
      }
});

test("the hint names the upload a choice needs, with room to spare", () => {
  assert.match(qualityHint(DEFAULT_QUALITY), /about 4 Mbit\/s of upload/);
  assert.match(qualityHint({ height: 1080, fps: 60, kbps: 6000 }), /fast computer.*60 fps/);
});

test("the last choices come back, and a quality that is no choice any more does not", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const sound = { noiseSuppression: true, echoCancellation: true };
  assert.deepEqual(rememberedChoices(storage), { quality: DEFAULT_QUALITY, sound });
  const picked = {
    quality: { height: 480, fps: 60, kbps: bitrates(480, 60)[0] },
    sound: { noiseSuppression: false, echoCancellation: true },
  };
  rememberChoices(picked, storage);
  assert.deepEqual(rememberedChoices(storage), picked);
  rememberChoices({ ...picked, quality: { ...picked.quality, kbps: 99_999 } }, storage);
  assert.deepEqual(rememberedChoices(storage).quality, DEFAULT_QUALITY);
  kept.set("zaal-golive", "{");
  assert.deepEqual(rememberedChoices(storage).quality, DEFAULT_QUALITY);
});

test("the picture is 16:9 in steps the encoder takes, and upright for a camera held upright", () => {
  assert.deepEqual(pictureSize(1080, false), { width: 1920, height: 1080 });
  assert.deepEqual(pictureSize(480, false), { width: 848, height: 480 });
  assert.deepEqual(pictureSize(720, true), { width: 720, height: 1280 });
});
