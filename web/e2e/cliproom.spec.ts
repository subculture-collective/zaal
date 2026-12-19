import type { ChildProcess } from "node:child_process";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { publishBarcode, record, stopAll } from "./recording.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

test("a streamer renames !clip and a submission gets one bot response", async ({
  page,
  browser,
}) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await openSection(page, "Chat");
  await page.getByLabel("Clip room command").fill("show");
  await page.getByLabel("Command replies").fill("show duplicate reply");
  await page.getByRole("button", { name: "Save chat commands" }).click();
  await expect(page.getByText("Chat commands saved.")).toBeVisible();
  const fan = await browser.newPage();
  const viewer = `fan_${unique()}`;
  await signUp(fan, viewer);
  await fan.goto(`${control.webUrl}/chat.html?broadcast=${name}.hang`);
  const box = fan.getByLabel("Message", { exact: true });
  for (const command of ["!clip", "!show"]) {
    await box.fill(`${command} https://youtu.be/abcdefghijk`);
    await box.press("Enter");
  }
  await expect(fan.locator("#log")).toContainText(`@${viewer} the clip room is closed.`);
  await expect(fan.locator("#log .chat-badge.bot")).toHaveCount(1);
  await expect(fan.locator("#log")).not.toContainText("duplicate reply");
  await page.goto(`${control.webUrl}/desk#clips`);
  await page.getByLabel("Clip approval").selectOption("auto");
  const end = new Date(Date.now() + 3600000);
  const localEnd = new Date(end.getTime() - end.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  await page.getByLabel("End time (optional, local)").fill(localEnd);
  await page.getByRole("button", { name: "Open room" }).click();
  await expect(page.getByText(/^Open until /)).toBeVisible();
  await box.fill("!show https://youtu.be/abcdefghijk");
  await box.press("Enter");
  await expect(fan.locator("#log")).toContainText(`@${viewer} queued your link.`);
  await expect(fan.locator("#log .chat-badge.bot")).toHaveCount(2);
  await page.getByRole("button", { name: "Close room" }).click();
  await expect(page.getByText("Submissions closed.")).toBeVisible();
  await fan.close();
});

test("only the owner controls the window in chat, even when the clip command is room", async ({
  page,
  browser,
}) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await openSection(page, "Chat");
  await page.getByLabel("Clip room command").fill("room");
  await page.getByRole("button", { name: "Save chat commands" }).click();
  await expect(page.getByText("Chat commands saved.")).toBeVisible();
  const fan = await browser.newPage();
  await signUp(fan, `fan_${unique()}`);
  const chat = `${control.webUrl}/chat.html?broadcast=${name}.hang`;
  await page.goto(chat);
  await fan.goto(chat);
  const owner = page.getByLabel("Message", { exact: true });
  const viewer = fan.getByLabel("Message", { exact: true });
  await viewer.fill("!room open");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("only the channel owner");
  await owner.fill("!room open 5m auto");
  await owner.press("Enter");
  await expect(page.locator("#log")).toContainText("clip room open.");
  await viewer.fill("!room https://youtu.be/abcdefghijk");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("queued your link.");
  await owner.fill("!room close");
  await owner.press("Enter");
  await expect(page.locator("#log")).toContainText("clip room closed.");
  await owner.fill("!room open 4s");
  await owner.press("Enter");
  await expect(page.locator("#log li").filter({ hasText: "clip room open." })).toHaveCount(2);
  await page.goto(`${control.webUrl}/desk#clips`);
  await expect(page.getByText(/^Open until /)).toBeVisible();
  await expect(page.getByText("Submissions closed.")).toBeVisible({ timeout: 10000 });
  await viewer.fill("!room https://clips.twitch.tv/Expired");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("the clip room is closed.");
  await expect(page.getByLabel("Clip approval")).toHaveValue("auto");
  await fan.close();
});

async function submit(browser: Browser, channel: string, url: string) {
  const viewer = `fan_${unique()}`;
  const fan = await browser.newPage();
  try {
    await signUp(fan, viewer);
    await fan.goto(`${control.webUrl}/chat.html?broadcast=${channel}.hang`);
    const box = fan.getByLabel("Message", { exact: true });
    await box.fill(`!clip ${url}`);
    await box.press("Enter");
    await expect(fan.locator("#log")).toContainText(`@${viewer} queued your link.`);
    return viewer;
  } finally {
    await fan.close();
  }
}

test("review, order and play chat submissions with buttons and keys", async ({ page, browser }) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await page.goto(`${control.webUrl}/desk#clips`);
  const room = page.getByRole("region", { name: "Clip room" });
  const pending = room.getByRole("list", { name: "Pending" });
  const approved = room.getByRole("list", { name: "Approved" });
  await room.getByRole("button", { name: "Open room" }).click();
  await expect(room.getByText("Open until you close it.")).toBeVisible();
  const yt = await submit(browser, name, "https://youtu.be/abcdefghijk");
  const twitch = await submit(browser, name, "https://clips.twitch.tv/ExampleSlug");
  const rejected = await submit(browser, name, "https://clips.twitch.tv/OtherSlug");
  await expect(pending.getByRole("listitem")).toHaveCount(3, { timeout: 10000 });
  await pending
    .getByRole("listitem")
    .filter({ hasText: rejected })
    .getByText("Reject")
    .press("Enter");
  await expect(pending).not.toContainText(rejected);
  await pending.getByText("Approve").first().click();
  await expect(approved).toContainText(yt);
  await pending.getByText("Approve").press("Space");
  await expect(approved).toContainText(twitch);
  const rows = approved.getByRole("listitem");
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows.last().getByText("Play")).toBeFocused();
  await rows.last().getByText("Move up").press("Enter");
  await expect(rows.first()).toContainText(twitch);
  await page.reload();
  await expect(rows.first()).toContainText(twitch);
  await rows.first().getByText("Move down").click();
  await expect(rows.first()).toContainText(yt);
  await expect(room.locator("iframe")).toHaveCount(0);
  // Verify the provider and parameters without relying on a live provider player.
  await page.route("https://www.youtube-nocookie.com/**", (r) => r.fulfill({ body: "" }));
  await page.route("https://clips.twitch.tv/**", (r) => r.fulfill({ body: "" }));
  await rows.first().getByText("Play").press("Enter");
  await expect(room.locator("iframe")).toHaveAttribute(
    "src",
    "https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1",
  );
  await rows.last().getByText("Play").click();
  await expect(room.locator("iframe")).toHaveAttribute(
    "src",
    `https://clips.twitch.tv/embed?clip=ExampleSlug&parent=${new URL(page.url()).hostname}&autoplay=true`,
  );
  await rows.last().getByText("Skip").press("Space");
  await expect(room.locator("iframe")).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await rows.first().getByText("Skip").click();
  await expect(rows).toHaveCount(0);
});

test("the audit log identifies desk removals and restrictions clear pending clips", async ({
  page,
  browser,
}) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await page.goto(`${control.webUrl}/desk#clips`);
  const room = page.getByRole("region", { name: "Clip room" });
  const pending = room.getByRole("list", { name: "Pending" });
  await room.getByRole("button", { name: "Open room" }).click();
  await expect(room.getByText("Open until you close it.")).toBeVisible();
  const rejected = await submit(browser, name, "https://clips.twitch.tv/Rejected");
  await pending.getByRole("button", { name: "Reject" }).click();
  const skipped = await submit(browser, name, "https://clips.twitch.tv/Skipped");
  await pending.getByText("Approve").click();
  await room.getByText("Skip", { exact: true }).click();
  await expect(room).not.toContainText(skipped);

  const timed = await submit(browser, name, "https://clips.twitch.tv/Timed");
  const banned = await submit(browser, name, "https://clips.twitch.tv/Banned");
  await expect(pending.getByRole("listitem")).toHaveCount(2, { timeout: 10000 });
  const admin = await browser.newPage();
  await signUp(admin, `admin_${unique()}`, "admin");
  await admin.goto(`${control.webUrl}/moderate?broadcast=${name}.hang`);
  const log = admin.getByRole("list", { name: "Audit log" });
  await expect(log).toContainText(`${name} rejected clip room item #`);
  await expect(log).toContainText(
    `from ${rejected} (https://clips.twitch.tv/Rejected) in chat:${name}.hang`,
  );
  await expect(log).toContainText(`${name} skipped clip room item #`);
  await expect(log).toContainText(
    `from ${skipped} (https://clips.twitch.tv/Skipped) in chat:${name}.hang`,
  );
  const messages = admin.getByRole("list", { name: "Messages", exact: true });
  await messages.getByRole("button", { name: timed, exact: true }).click();
  await admin.getByRole("button", { name: "Time out" }).click();
  await expect(pending).not.toContainText(timed, { timeout: 10000 });
  await expect(pending).toContainText(banned);
  await messages.getByRole("button", { name: banned, exact: true }).click();
  await admin.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(pending.getByRole("listitem")).toHaveCount(0, { timeout: 10000 });
  await admin.close();
});

async function pairSource(page: Page, browser: Browser) {
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Pair clip room browser source" }).click();
  const setup = await popup;
  const instructions = await setup.locator("#overlay p").textContent();
  const code = instructions?.trim().split(" ").at(-1) ?? "";
  await setup.close();
  const obs = await browser.newPage();
  const source = `${control.webUrl}/cliproom.html`;
  const snapshot = `${control.webUrl}/api/channel/cliproom/source`;
  expect((await page.request.get(snapshot)).status()).toBe(401);
  await obs.goto(source);
  await obs.getByLabel("Pairing code").fill(code);
  const initial = obs.waitForResponse(snapshot);
  await obs.getByRole("button", { name: "Pair" }).click();
  expect(await (await initial).json()).toBeNull();
  await expect(obs).toHaveURL(source);
  const replay = await obs.request.post(`${control.webUrl}/api/channel/events/source`, {
    headers: { Authorization: `Bearer ${code}` },
  });
  expect(replay.status()).toBe(401);
  return obs;
}

test("play a Zaal clip and seek to a submitted recording time", async ({ page, browser }) => {
  test.setTimeout(180000);
  const children: ChildProcess[] = [];
  try {
    const name = `room_${unique()}`;
    const stream = `${name}.hang`;
    const recorder = record(stream, children);
    const publisher = publishBarcode(stream, children);
    await expect.poll(recorder.started, { timeout: 30000 }).toBe(true);
    await signUpStreamer(page, name);
    await page.goto(`${control.webUrl}/desk#clips`);
    const room = page.getByRole("region", { name: "Clip room" });
    await room.getByLabel("Clip approval").selectOption("auto");
    await room.getByRole("button", { name: "Open room" }).click();
    await expect(room.getByText("Open until you close it.")).toBeVisible();
    const vod = `${control.webUrl}/api/vods?broadcast=${stream}`;
    let recording = "";
    await expect
      .poll(
        async () => {
          const current = (await (await page.request.get(`${vod}&live=1`)).json()).recordings?.[0];
          recording = current?.id;
          return current?.duration_ms ?? 0;
        },
        { timeout: 60000, intervals: [1000] },
      )
      .toBeGreaterThan(10000);
    publisher.kill("SIGINT");
    await expect
      .poll(async () => (await (await page.request.get(vod)).json()).recordings?.[0]?.id, {
        timeout: 60000,
        intervals: [1000],
      })
      .toBe(recording);
    const made = await page.request.post(`${control.webUrl}/api/clips`, {
      data: { broadcast: stream, recording, start_ms: 0, duration_ms: 5000, title: "Opening" },
    });
    expect(made.status()).toBe(201);
    const clip = await made.json();
    const fan = await submit(browser, name, control.webUrl + clip.page);
    const second = await submit(
      browser,
      name,
      `${control.webUrl}/?broadcast=${stream}&recording=${recording}&t=6`,
    );
    const rows = room.getByRole("list", { name: "Approved" }).getByRole("listitem");
    await expect(rows.first()).toContainText("Opening", { timeout: 20000 });
    await expect(rows.first()).toContainText(`@${fan}`);
    await expect(rows.first()).toContainText(/0:0[1-9]/);
    await expect(rows.last()).toContainText("Starts at 0:06");
    await expect(rows.last()).toContainText(/Zaal recording · \d+:\d{2}/, { timeout: 15000 });
    const obs = await pairSource(page, browser);
    const overlay = obs.locator("#overlay");
    const started = performance.now();
    await rows.first().getByText("Play").click();
    await expect(overlay).toHaveText(`Now showing · Opening · @${fan}`, { timeout: 1000 });
    expect(performance.now() - started).toBeLessThan(1000);
    await obs.reload();
    await expect(overlay).toHaveText(`Now showing · Opening · @${fan}`);
    const video = room.locator("video");
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15000 })
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      document.addEventListener(
        "seeked",
        (e) => {
          if (e.target instanceof HTMLVideoElement)
            e.target.dataset.seek = String(e.target.currentTime);
        },
        true,
      );
    });
    await rows.last().getByText("Play").press("Enter");
    await expect(overlay).toContainText(`@${second}`, { timeout: 1000 });
    await expect(video).toHaveAttribute("data-seek", /^6(\.|$)/, { timeout: 15000 });
    await rows.last().getByText("Skip").click();
    await expect(video).toHaveCount(0);
    await expect(overlay).toHaveText("", { timeout: 1000 });
    await obs.close();
  } finally {
    await stopAll(children);
  }
});

test("a paired clip source recovers a missed change on reconnect", async ({ page }) => {
  const channel = "events:owner";
  let connections = 0;
  let disconnect: (() => Promise<void>) | undefined;
  await page.route("**/api/channel/events/source", (route) =>
    route.fulfill({ json: { token: "scoped", channel, credential: "renewable" } }),
  );
  await page.route("**/api/channel/cliproom/source", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer renewable");
    expect(route.request().headers().cookie).toBeUndefined();
    return route.fulfill({
      json: { title: connections < 2 ? "First" : "<b>Second</b>", submitter: "Fan" },
    });
  });
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    socket.onMessage((message) => {
      const cmd = JSON.parse(String(message));
      if (!cmd.connect) return;
      connections++;
      disconnect = () => socket.close();
      socket.send(
        JSON.stringify({ id: cmd.id, connect: { client: "obs", subs: { [channel]: {} } } }),
      );
    });
  });
  await page.goto("/cliproom.html");
  await page.getByLabel("Pairing code").fill("once");
  await page.getByRole("button", { name: "Pair" }).click();
  const overlay = page.locator("#overlay");
  await expect(overlay).toContainText("First");
  await expect.poll(() => connections).toBe(1);
  await disconnect?.();
  await expect(overlay).toHaveText("Now showing · <b>Second</b> · @Fan", { timeout: 4000 });
});
