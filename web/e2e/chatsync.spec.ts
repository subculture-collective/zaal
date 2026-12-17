// Chat on the watch page. A viewer on live sees each message as it arrives, with the video
// playing or paused. A viewer who is behind live, rewound into the live recording, gets a
// replay of the chat against the picture, with no box to send from. wallclock.spec.ts checks
// that messages beat the picture at several delays; vod.spec.ts checks the replay of a past
// broadcast. A viewer whose connection drops gets what they missed from history, and a line
// where history did not reach back far enough.
import type { ChildProcess } from "node:child_process";
import { type Browser, expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { Centrifuge } from "centrifuge";
import { signUp, unique } from "./accounts.ts";
import { expectPlaying } from "./player.ts";
import { publishBarcode, record, stopAll } from "./recording.ts";
import { chat, control } from "./stack.ts";

const children: ChildProcess[] = [];
test.afterEach(() => stopAll(children));

/** Signs up a new account and opens the watch page with it, so the page can send. */
async function watch(page: Page, broadcast: string, name: string): Promise<void> {
  await signUp(page, name);
  await page.goto(`${control.webUrl}/?broadcast=${broadcast}`);
  await expect(page.locator("#chat-status")).toHaveText(`joined chat:${broadcast} as ${name}`);
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel("Message").fill(text);
  await page.getByLabel("Message").press("Enter");
}

const message = (page: Page, text: string) => page.locator("#chat-log li", { hasText: text });

test("with no video, the watch page shows messages at once", async ({ page }) => {
  const run = unique();
  const tag = `no-video-${run}`;
  await watch(page, `${tag}.hang`, `novideo_${run}`);
  await send(page, tag);
  await expect(message(page, tag)).toBeVisible({ timeout: 1000 });
});

test("on live, a message shows at once, with the video playing or paused", async ({ page }) => {
  const run = unique();
  const tag = `live-${run}`;
  await watch(page, "test.hang", `live_${run}`);
  await expectPlaying(page, 1280, 720);
  await send(page, `${tag} playing`);
  await expect(message(page, `${tag} playing`)).toBeVisible({ timeout: 1000 });

  // Pausing a live stream stays on live, so chat stays live and does not wait for play.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await send(page, `${tag} paused`);
  await expect(message(page, `${tag} paused`)).toBeVisible({ timeout: 1000 });
});

test("rewound into the live recording, chat is a replay with no box to send from", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const run = unique();
  const stream = `chatsync${run}.hang`;
  const recorder = record(stream, children);
  publishBarcode(stream, children);
  await expect
    .poll(() => recorder.started(), { timeout: 30_000, message: recorder.log() })
    .toBe(true);

  // The page looks for the live recording only for a channel the directory lists, and this
  // stream belongs to no account, so the test lists it.
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            name: stream.replace(/\.hang$/, ""),
            broadcast: stream,
            viewers: 1,
            title: "",
            category: "",
            tags: [],
            language: "",
            mature: false,
          },
        ],
      },
    }),
  );
  await watch(page, stream, `rewind_${run}`);
  await expectPlaying(page, 1280, 720);
  await send(page, `live ${run}`);
  await expect(message(page, `live ${run}`)).toBeVisible({ timeout: 1000 });

  // The seek bar covers the live recording once the recorder has stored some of it.
  const seek = page.getByLabel("Seek");
  await expect
    .poll(async () => Number(await seek.getAttribute("max")), { timeout: 60_000 })
    .toBeGreaterThan(8);

  await seek.focus();
  await page.keyboard.press("Home");
  const note = page.locator("#chat-replay-note");
  await expect(note).toHaveText("Chat replay. Go back to live to chat.");
  await expect(page.locator("#chat-status")).toHaveText(new RegExp(`messages in chat:${stream}$`));
  await expect(page.getByLabel("Message")).toHaveCount(0);

  // The replay's times are times into the recording, as the seek bar writes them, and pressing
  // one seeks there. The message sent above is in the recording, a little after its start.
  const [recording] = (
    await (await page.request.get(`/api/vods?broadcast=${stream}&live=1`)).json()
  ).recordings;
  await seek.fill(String(Math.max(0, Number(await seek.getAttribute("max")) - 3)));
  const time = message(page, `live ${run}`).locator("button.chat-video-time");
  await expect(time).toBeVisible({ timeout: 30_000 });
  const at = Number(await message(page, `live ${run}`).getAttribute("data-received-at"));
  const expected = (at - Date.parse(recording.started_at)) / 1000;
  const shown = ((await time.textContent()) ?? "")
    .split(":")
    .reduce((n, part) => n * 60 + +part, 0);
  expect(Math.abs(shown - expected)).toBeLessThan(1);
  await time.click();
  await expect
    .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeLessThan(expected + 2);
  expect(
    Math.abs(
      (await page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)) - expected,
    ),
  ).toBeLessThan(2);
  await expect(page.getByLabel("Message")).toHaveCount(0);

  await page.locator("#volume").fill("0.4");
  await expect(page.locator("video")).toHaveJSProperty("volume", 0.4);
  await expect(page.locator("video")).toHaveJSProperty("muted", false);

  // Back on live, the box returns and messages show at once again.
  await page.getByRole("button", { name: "Return to live" }).click();
  await expect(page.locator("#chat-status")).toHaveText(`joined chat:${stream} as rewind_${run}`);
  await expect(note).toHaveCount(0);
  await expect(page.locator("#volume")).toHaveValue("0.4");
  await send(page, `back ${run}`);
  await expect(message(page, `back ${run}`)).toBeVisible({ timeout: 1000 });
});

/** A new account's chat connection, made outside any page. */
async function chatter(browser: Browser, name: string): Promise<Centrifuge> {
  const page = await (await browser.newContext()).newPage();
  await signUp(page, name);
  const { token } = await page.evaluate(async () => (await fetch("/api/chat/token")).json());
  await page.context().close();
  const client = new Centrifuge(chat.gatewayUrl, { token });
  client.connect();
  return client;
}

test("a reconnect that missed messages marks the gap, and one that missed none does not", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const run = unique();
  const channel = `chat:gap-${run}.hang`;
  // Three senders, as one account may send only so many messages at once.
  const senders = await Promise.all(
    ["a", "b", "c"].map((who) => chatter(browser, `${who}_gap_${run}`)),
  );
  const say = (i: number, text: string) => senders[i % 3].rpc("chat:send", { channel, text });

  // Every connection to the chat gateway passes through here, so the test can drop it and keep
  // the viewer away.
  const page = await (await browser.newContext()).newPage();
  let away = false;
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/connection\/websocket/, (route) => {
    if (away) return route.close();
    socket = route;
    route.connectToServer();
  });
  const status = page.getByRole("status");
  const joined = `reading ${channel}; sign in to send`;
  await page.goto(`${control.webUrl}/chat.html?broadcast=${channel.slice(5)}`);
  await expect(status).toHaveText(joined);
  const rows = page.locator("#log li");
  await say(0, "before");
  await expect(rows).toHaveText([/: before$/]);

  /** Drops the connection, sends while the viewer is away, and lets them back. */
  async function miss(round: number, count: number) {
    away = true;
    await socket?.close();
    await expect(status).not.toHaveText(joined);
    for (let i = 0; i < count; i++) await say(i, `round${round} ${i}`);
    away = false;
    await expect(status).toHaveText(joined, { timeout: 30_000 });
  }

  // 54 messages while away: history gives the last 50, so the first four are missed.
  await miss(1, 54);
  await expect(rows.last()).toHaveText(/: round1 53$/);
  // Three while away: history reaches back, so nothing is marked and nothing shows twice.
  await miss(2, 3);
  await expect(rows.last()).toHaveText(/: round2 2$/);
  const texts = await rows.allTextContents();
  expect(texts.slice(-4).map((text) => text.replace(/^.*: /, ""))).toEqual([
    "round1 53",
    "round2 0",
    "round2 1",
    "round2 2",
  ]);

  // The log keeps only the rows in view, so the gap shows at the top.
  await page.locator("#log").evaluate((log) => log.scrollTo(0, 0));
  await expect(rows.nth(0)).toHaveText(/: before$/);
  await expect(rows.nth(1)).toHaveText("Some messages were missed");
  await expect(rows.nth(1)).toHaveClass("chat-gap");
  await expect(rows.nth(2)).toHaveText(/: round1 4$/);
  await expect(page.locator("#log li.chat-gap")).toHaveCount(1);

  for (const client of senders) client.disconnect();
  await page.context().close();
});
