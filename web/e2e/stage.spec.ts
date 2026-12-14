// Stage rooms end to end: a streamer makes an invite link, two guests open it in
// browsers of their own and join a local LiveKit, and each sees and hears the other.
// The guests' cameras are canvases with the wall clock burned in as a barcode (the
// layout burned.ts reads), so each guest measures the other's video delay. Their
// microphones are Chromium's fake device.
import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { guest, sees } from "./guests.ts";
import { control } from "./stack.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

test("a streamer invites two guests, who see each other within 300 ms", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const streamer = `st_${unique()}`;
  await signUp(page, streamer, "streamer");
  await page.goto(`${control.webUrl}/stage.html`);
  await expect(page.getByRole("status")).toHaveText(`signed in as ${streamer}`);
  await page.getByRole("button", { name: "Make an invite link" }).click();
  await expect(page.getByRole("status")).toHaveText(/^invite link made/);
  const invite = await page.getByLabel("Invite link").inputValue();
  expect(invite).toMatch(/\/stage\.html#invite=[\w-]{43}$/);

  // Without a valid invite there is no token, and LiveKit admits no one without one.
  const stranger = await browser.newContext();
  const refused = await stranger.newPage();
  await refused.goto(invite.replace(/=.*/, `=${"A".repeat(43)}`));
  await refused.getByLabel("Your name").fill("stranger");
  await refused.getByRole("button", { name: "Join with camera and microphone" }).click();
  await expect(refused.getByRole("status")).toHaveText(
    "this invite is unknown, revoked or expired",
  );
  await expect(refused.locator("figure")).toHaveCount(0);
  await stranger.close();

  const a = await guest(browser, invite, "guest_a");
  const b = await guest(browser, invite, "guest_b");
  await sees(a, "guest_b (guest)");
  await sees(b, "guest_a (guest)");

  // Let the encoders settle, then sample 10 s of frames each way.
  await a.waitForTimeout(3_000);
  await a.evaluate(() => window.measureStage("guest_b"));
  await b.evaluate(() => window.measureStage("guest_a"));
  await a.waitForTimeout(10_000);
  const result: Record<string, { frames: number; size: string; median: number; p95: number }> = {};
  for (const [direction, viewer, from] of [
    ["guest_a → guest_b", b, "guest_a"],
    ["guest_b → guest_a", a, "guest_b"],
  ] as const) {
    const delays = (await viewer.evaluate((name) => window.stageDelays[name], from)).sort(
      (x, y) => x - y,
    );
    // The tiles are small, so LiveKit's adaptive stream sends a low simulcast layer.
    const size = await viewer
      .locator("figure:not(.local)", { hasText: `${from} (guest)` })
      .locator("video")
      .evaluate((v: HTMLVideoElement) => `${v.videoWidth}x${v.videoHeight}`);
    result[direction] = {
      frames: delays.length,
      size,
      median: percentile(delays, 0.5),
      p95: percentile(delays, 0.95),
    };
  }
  console.log(`stage: guest-to-guest video delay, ms: ${JSON.stringify(result)}`);
  await testInfo.attach("guest-to-guest delay", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
  for (const [direction, r] of Object.entries(result)) {
    // At least 10 frames a second came through; LiveKit sends the 640x360 layer at up to 20.
    expect(r.frames, direction).toBeGreaterThan(100);
    expect(r.median, direction).toBeLessThan(300);
  }

  // The streamer joins with Chromium's fake camera; both guests see them.
  await page.getByRole("button", { name: "Join my stage" }).click();
  await expect(page.getByRole("status")).toHaveText(`on stage in ${streamer.toLowerCase()}`);
  await sees(a, `${streamer} (streamer)`);
  await sees(b, `${streamer} (streamer)`);
  await expect(page.locator("figure:not(.local)")).toHaveCount(2);

  // Revoking the link stops new guests; the ones on stage stay.
  await page.getByRole("button", { name: "Revoke invite links" }).click();
  await expect(page.getByRole("status")).toHaveText("invite links revoked");
  const late = await page.request.post(`${control.webUrl}/api/stage/join`, {
    data: { invite: new URL(invite).hash.slice("#invite=".length), name: "late" },
  });
  expect(late.status()).toBe(403);
  await expect(a.locator("figure:not(.local)")).toHaveCount(2);

  await a.getByRole("button", { name: "Leave" }).click();
  await expect(a.getByRole("status")).toHaveText("left the stage");
  await expect(b.locator("figure:not(.local)")).toHaveCount(1);
});

const inviteLifetimes = [
  ["15 minutes", 900],
  ["1 hour", 3600],
  ["8 hours", 28_800],
  ["24 hours", 86_400],
] as const;

test("a streamer chooses how long an invite lasts and copies it", async ({ page }) => {
  const streamer = `st_${unique()}`;
  await signUp(page, streamer, "streamer");
  await page.goto(`${control.webUrl}/stage.html`);
  await expect(page.getByRole("status")).toHaveText(`signed in as ${streamer}`);

  // Before the first invite, the page says what joining means.
  const note = page.getByRole("region", { name: "Guest invites" }).locator(".note");
  await expect(note).toContainText("Guests appear in the broadcast and in its recording");
  await expect(note).toContainText("until it expires or you revoke your invite links");
  await expect(page.getByLabel("Invite link")).toHaveCount(0);

  const lifetime = page.getByLabel("Invite lasts");
  await expect(lifetime.locator("option")).toHaveText(inviteLifetimes.map(([label]) => label));
  await expect(lifetime).toHaveValue("3600");

  for (const [label, seconds] of inviteLifetimes) {
    await lifetime.selectOption({ label });
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/stage/invites") && r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Make an invite link" }).click(),
    ]);
    expect(response.request().postDataJSON()).toEqual({ expires_in: seconds });
    const made = await response.json();
    // The server counted the lifetime from about now, and the page shows the server's expiry.
    const left = (Date.parse(made.expires_at) - Date.now()) / 1000;
    expect(left, label).toBeGreaterThan(seconds - 30);
    expect(left, label).toBeLessThanOrEqual(seconds);
    await expect(page.locator("time")).toHaveAttribute(
      "dateTime",
      new Date(made.expires_at).toISOString(),
    );
    await expect(page.locator(".invite-expiry")).toContainText("Works until");
  }

  // The link stays out of analytics: its field is blocked from session replays, and Copy
  // uses the clipboard API, which raises no copy event for the page to track.
  const field = page.getByLabel("Invite link");
  await expect(field).toHaveClass(/rr-block/);
  const link = await field.inputValue();

  // Copy puts the link on the clipboard and says Copied for a moment.
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();

  // When the browser refuses the clipboard, the link is selected for copying by hand.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  });
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("status")).toContainText("could not copy the link");
  await expect(page.getByRole("button", { name: "Copied" })).toHaveCount(0);
  expect(
    await field.evaluate((input: HTMLInputElement) =>
      input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
    ),
  ).toBe(link);
});

test("a guest's page says what joining means above Join", async ({ page, browser }) => {
  const streamer = `st_${unique()}`;
  await signUp(page, streamer, "streamer");
  const invite = (await page.request
    .post(`${control.webUrl}/api/stage/invites`, { data: {} })
    .then((r) => r.json())) as { invite_url: string };

  const context = await browser.newContext();
  const guestPage = await context.newPage();
  await guestPage.goto(invite.invite_url);
  const note = guestPage.locator(".note");
  await expect(note).toContainText("you appear in the streamer's broadcast and in its recording");
  await expect(note).toContainText("until it expires or the streamer revokes it");
  const join = guestPage.getByRole("button", { name: "Join with camera and microphone" });
  const [noteBox, joinBox] = [await note.boundingBox(), await join.boundingBox()];
  expect(noteBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(joinBox?.y ?? 0);
  await context.close();
});
