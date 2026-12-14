// The watch page's info row and tab title (#410): a finished recording shows its own title,
// category, age and views, not the channel's current ones, and the tab names what is playing.
// Live, the tab follows the channel's title as the streamer changes it, and a count of unread
// mentions goes in front of it and clears from it without losing it.
import type { ChildProcess } from "node:child_process";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { publishBarcode, record, stopAll } from "./recording.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

const children: ChildProcess[] = [];
test.afterEach(() => stopAll(children));

/** The channel page polls the channel's info every minute. */
const INFO_POLL_MS = 60_000;

/** Sets the streamer's stream title and category, from the page, which holds the session. */
async function setInfo(page: Page, name: string, info: { title: string; category: string }) {
  const status = await page.evaluate(
    async ({ path, body }) =>
      (
        await fetch(path, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
    { path: `/api/channels/${name}/info`, body: info },
  );
  expect(status).toBe(200);
}

test("a recording shows its own title, category, age and views, and the tab follows the title", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const run = unique();
  // No underscore: the recorder does not start on a stream name with one.
  const name = `vinfo${run}`;
  const stream = `${name}.hang`;
  await signUpStreamer(page, name);
  await setInfo(page, name, { title: "First stream", category: "Speedrunning" });
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect
    .poll(() => recorder.started(), { timeout: 30_000, message: recorder.log() })
    .toBe(true);

  // Live: the tab and the row say what the channel says now.
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  const bar = page.getByRole("region", { name: "Channel" });
  await expect(page).toHaveTitle(`First stream · ${name} · Zaal`);
  await expect(bar.locator(".channel-title")).toHaveText("First stream");
  // Listing the recording notes the title it has now.
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/vods?broadcast=${stream}&live=1`)).json()).recordings
          .length,
      { timeout: 60_000, intervals: [1_000], message: recorder.log() },
    )
    .toBe(1);

  // The streamer renames the stream; the tab and the row follow, with no reload.
  await setInfo(page, name, { title: "Second title", category: "Retro" });
  await expect(page).toHaveTitle(`Second title · ${name} · Zaal`, {
    timeout: INFO_POLL_MS + 30_000,
  });
  await expect(bar.locator(".channel-title")).toHaveText("Second title");

  await page.waitForTimeout(4_000);
  publisher.kill("SIGINT");
  let listed: { id: string; started_at: string; title?: string; category?: string }[] = [];
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}`);
        listed = response.ok() ? (await response.json()).recordings : [];
        return listed.length;
      },
      { timeout: 60_000, intervals: [1_000], message: recorder.log() },
    )
    .toBe(1);
  const [recording] = listed;
  // The server kept what the channel said when the recording was first listed.
  expect(recording).toMatchObject({ title: "First stream", category: "Speedrunning" });
  // Playing it counts a view.
  expect((await page.request.get(`/api/vods/${stream}/${recording.id}/index.m3u8`)).ok()).toBe(
    true,
  );

  // The recording: its own title, category, age and views, and not the channel's now.
  await page.goto(
    `${control.webUrl}/?${new URLSearchParams({ broadcast: stream, recording: recording.id })}`,
  );
  await expect(page).toHaveTitle(`First stream · ${name} · Zaal`);
  await expect(bar.locator(".channel-title")).toHaveText("First stream");
  const category = bar.getByRole("link", { name: "Speedrunning" });
  await expect(category).toHaveAttribute("href", /^\/category\.html\?.*Speedrunning/i);
  await expect(bar.getByText("Second title")).toHaveCount(0);
  await expect(bar.getByText("Retro")).toHaveCount(0);
  const age = bar.locator("time.recording-age");
  await expect(age).toHaveText(/^(just now|\d+ minutes? ago)$/);
  await expect(age).toHaveAttribute("datetime", recording.started_at);
  await expect(age).toHaveAttribute("title", /\d{4}/);
  await expect(bar.locator(".recording-views")).toHaveText("1 view");
  // Nothing of a live broadcast: no LIVE tag, no viewers, no uptime.
  await expect(bar.locator(".live-tag")).toHaveCount(0);
  await expect(bar.locator(".viewers")).toHaveCount(0);
  await expect(bar.locator(".uptime")).toHaveCount(0);
  // The title is the channel's name for the page, the recording's title for the tab, still.
  await expect(bar.getByRole("heading", { name })).toBeVisible();
});

/** Makes the page look hidden or shown to its own scripts, as a tab behind another does. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((hide) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hide ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function viewerPage(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext({ locale: "en-US" })).newPage();
  await signUp(page, name);
  return page;
}

test("a mention count shows in front of the watch page's title, and clears from it", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const run = unique();
  const name = `vment_${run}`;
  const stream = `${name}.hang`;
  await signUpStreamer(page, name);
  await setInfo(page, name, { title: "Raid night", category: "Retro" });

  const alice = await viewerPage(browser, `alice_${run}`);
  await alice.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expect(alice.locator("#chat-status")).toHaveText(`joined chat:${stream} as alice_${run}`);
  await expect(alice).toHaveTitle(`Raid night · ${name} · Zaal`);

  const bob = await viewerPage(browser, `bob_${run}`);
  await bob.goto(`${control.webUrl}/chat.html?broadcast=${stream}`);
  await expect(bob.getByRole("status")).toHaveText(`joined chat:${stream} as bob_${run}`);
  const say = async (text: string) => {
    await bob.getByLabel("Message", { exact: true }).fill(text);
    await bob.getByRole("button", { name: "Send" }).click();
  };

  // A hidden page counts the mention in front of the title.
  await setHidden(alice, true);
  await say(`hey @alice_${run}`);
  await expect(alice).toHaveTitle(`(1) Raid night · ${name} · Zaal`);

  // The streamer renames the stream while mentions are unread: the new title keeps the count.
  await setInfo(page, name, { title: "Raid two", category: "Retro" });
  await expect(alice).toHaveTitle(`(1) Raid two · ${name} · Zaal`, {
    timeout: INFO_POLL_MS + 30_000,
  });

  // Showing the page clears the count and leaves the title.
  await setHidden(alice, false);
  await expect(alice).toHaveTitle(`Raid two · ${name} · Zaal`);
});
