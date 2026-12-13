// Chat on the watch page. A viewer on live sees each message as it arrives, with the video
// playing or paused. A viewer who is behind live, rewound into the live recording, gets a
// replay of the chat against the picture, with no box to send from. wallclock.spec.ts checks
// that messages beat the picture at several delays; vod.spec.ts checks the replay of a past
// broadcast.
import type { ChildProcess } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { expectPlaying } from "./player.ts";
import { publishBarcode, record, stopAll } from "./recording.ts";
import { control } from "./stack.ts";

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

  // Back on live, the box returns and messages show at once again.
  await page.getByRole("button", { name: "Return to live" }).click();
  await expect(page.locator("#chat-status")).toHaveText(`joined chat:${stream} as rewind_${run}`);
  await expect(note).toHaveCount(0);
  await send(page, `back ${run}`);
  await expect(message(page, `back ${run}`)).toBeVisible({ timeout: 1000 });
});
