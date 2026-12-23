// What Playwright's three browsers say about decoding AV1 and H.264, asked the
// ways the player could ask. Run from web/, where Playwright is installed:
//
//   node ../spikes/s10-av1/decode.mjs
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium, firefox, webkit } = createRequire(join(process.cwd(), "package.json"))("@playwright/test");

// WebCodecs needs a secure context, which about:blank is not.
const server = createServer((_, response) => response.setHeader("content-type", "text/html").end("<p>"));
await new Promise((resolve) => server.listen(Number(process.env.PORT ?? 21290), "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const ask = async () => {
  const codecs = { "AV1 720p60": "av01.0.08M.08", "H.264 720p60": "avc1.640020" };
  const rows = [];
  for (const [name, codec] of Object.entries(codecs)) {
    const row = { name };
    for (const hardwareAcceleration of ["no-preference", "prefer-hardware", "prefer-software"]) {
      const config = { codec, codedWidth: 1280, codedHeight: 720, hardwareAcceleration };
      row[hardwareAcceleration] = globalThis.VideoDecoder
        ? await VideoDecoder.isConfigSupported(config).then(
            ({ supported }) => supported,
            (error) => String(error),
          )
        : "no VideoDecoder";
    }
    const video = { contentType: `video/mp4; codecs="${codec}"`, width: 1280, height: 720, bitrate: 2_200_000, framerate: 60 };
    const { supported, smooth, powerEfficient } = await navigator.mediaCapabilities
      .decodingInfo({ type: "media-source", video })
      .catch((error) => ({ supported: String(error) }));
    row.decodingInfo = { supported, smooth, powerEfficient };
    row.mse = globalThis.MediaSource?.isTypeSupported(video.contentType) ?? "no MediaSource";
    rows.push(row);
  }
  return rows;
};

for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await type.launch().catch((error) => console.log(name, String(error).split("\n")[0]));
  if (!browser) continue;
  const page = await browser.newPage();
  await page.goto(url);
  console.log(name, browser.version());
  for (const row of await page.evaluate(ask)) console.log(" ", JSON.stringify(row));
  await browser.close();
}
server.close();
