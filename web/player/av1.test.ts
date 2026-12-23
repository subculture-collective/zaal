import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodesAv1InHardware, playable, playableSoFar } from "./av1.ts";

const ladder = [
  { name: "source", codec: "avc1.64002a", height: 1080, source: true },
  { name: "720p", codec: "avc3.4d0020", height: 720, source: false },
  { name: "360p", codec: "avc3.4d001e", height: 360, source: false },
  { name: "720p-av1", codec: "av01.0.08M.08", height: 720, source: false },
];
const names = (renditions: typeof ladder, av1: boolean) =>
  playable(renditions, (rendition) => rendition, av1).map(({ name }) => name);

test("without AV1 in hardware, the AV1 rungs are left out", () => {
  assert.deepEqual(names(ladder, false), ["source", "720p", "360p"]);
});

test("with it, an AV1 rung replaces the other of its size, but not the source", () => {
  assert.deepEqual(names(ladder, true), ["source", "360p", "720p-av1"]);
  const [source, , , rung] = ladder;
  const same = [{ ...source, height: 720 }, rung];
  assert.deepEqual(names(same, true), ["source", "720p-av1"]);
});

test("a stream with nothing but AV1 keeps it", () => {
  assert.deepEqual(names([ladder[3]], false), ["720p-av1"]);
});

test("only a stream with AV1 waits for the browser's answer", () => {
  const h264 = ladder.slice(0, 3);
  const soFar = (renditions: typeof ladder, answer: () => boolean | undefined) =>
    playableSoFar(renditions, (rendition) => rendition, answer);
  assert.deepEqual(
    soFar(h264, () => assert.fail("asked")),
    h264,
  );
  assert.equal(
    soFar(ladder, () => undefined),
    undefined,
  );
  assert.deepEqual(
    soFar(ladder, () => false),
    h264,
  );
});

const real = {
  navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
  VideoDecoder: Object.getOwnPropertyDescriptor(globalThis, "VideoDecoder"),
};
afterEach(() => {
  for (const [name, property] of Object.entries(real)) {
    if (property) Object.defineProperty(globalThis, name, property);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** A browser that gives these answers; `undefined` for one without WebCodecs. */
function browser(
  info: { supported: boolean; smooth: boolean; powerEfficient: boolean } | Error,
  preferHardware?: boolean,
) {
  const decodingInfo = async () => {
    if (info instanceof Error) throw info;
    return info;
  };
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true });
  define("navigator", { mediaCapabilities: { decodingInfo } });
  define(
    "VideoDecoder",
    preferHardware === undefined
      ? undefined
      : { isConfigSupported: async () => ({ supported: preferHardware }) },
  );
}

const hardware = { supported: true, smooth: true, powerEfficient: true };

test("a browser counts only when it says it decodes AV1 in hardware", async () => {
  browser(hardware, true);
  assert.equal(await decodesAv1InHardware("webcodecs"), true);
  assert.equal(await decodesAv1InHardware("mse"), true);

  // Firefox with only a software decoder, which it also gives for "prefer-hardware".
  browser({ ...hardware, powerEfficient: false }, true);
  assert.equal(await decodesAv1InHardware("webcodecs"), false);
  assert.equal(await decodesAv1InHardware("mse"), false);

  browser({ ...hardware, smooth: false }, true);
  assert.equal(await decodesAv1InHardware("mse"), false);
});

test("WebCodecs is asked separately", async () => {
  browser(hardware, false);
  assert.equal(await decodesAv1InHardware("webcodecs"), false);
  assert.equal(await decodesAv1InHardware("mse"), true);
  browser(hardware);
  assert.equal(await decodesAv1InHardware("webcodecs"), false);
});

test("a browser that refuses to answer counts as no", async () => {
  browser(new TypeError("unknown codec"), true);
  assert.equal(await decodesAv1InHardware("mse"), false);
});

test("a browser that has not answered after 300 ms counts as no", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const never = new Promise<never>(() => {});
  const silent = (info: Promise<unknown>) => {
    browser(hardware);
    navigator.mediaCapabilities.decodingInfo = () => info as Promise<MediaCapabilitiesDecodingInfo>;
    Object.defineProperty(globalThis, "VideoDecoder", {
      value: { isConfigSupported: () => never },
      configurable: true,
    });
  };
  for (const [engine, info] of [
    ["mse", never],
    ["webcodecs", never],
    // It answers the first question and not the second.
    ["webcodecs", Promise.resolve(hardware)],
  ] as const) {
    silent(info);
    let answer: boolean | undefined;
    const asked = decodesAv1InHardware(engine).then((yes) => {
      answer = yes;
    });
    t.mock.timers.tick(299);
    await new Promise(setImmediate);
    assert.equal(answer, undefined);
    t.mock.timers.tick(1);
    await asked;
    assert.equal(answer, false);
  }
});
