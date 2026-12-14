// Stage rooms end to end: a streamer makes an invite link, two guests open it in
// browsers of their own and join a local LiveKit, and each sees and hears the other.
// The guests' cameras are canvases with the wall clock burned in as a barcode (the
// layout burned.ts reads), so each guest measures the other's video delay. Their
// microphones are Chromium's fake device.
import { type Browser, expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { guest, sees, setup } from "./guests.ts";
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
  await refused.getByRole("button", { name: "Go on stage" }).click();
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
  await page.getByRole("button", { name: "Go on stage" }).click();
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
  const join = guestPage.getByRole("button", { name: "Go on stage" });
  const [noteBox, joinBox] = [await note.boundingBox(), await join.boundingBox()];
  expect(noteBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(joinBox?.y ?? 0);
  await context.close();
});

/** A signed-up streamer's invite link, made through the API. */
async function makeInvite(page: Page): Promise<string> {
  await signUp(page, `st_${unique()}`, "streamer");
  const made = (await page.request
    .post(`${control.webUrl}/api/stage/invites`, { data: {} })
    .then((r) => r.json())) as { invite_url: string };
  return made.invite_url;
}

/** The tile of the person with this name, as another guest sees it. */
const tileOf = (viewer: Page, name: string) =>
  viewer.locator("figure:not(.local)", { hasText: `${name} (guest)` });

const camera = (page: Page) => page.getByLabel("Camera", { exact: true });
const microphone = (page: Page) => page.getByLabel("Microphone", { exact: true });

/** A guest's page opened plainly, with Chromium's own fake camera and microphone. */
async function plainGuest(browser: Browser, invite: string, init?: () => void): Promise<Page> {
  const context = await browser.newContext({ permissions: ["camera", "microphone"] });
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  await page.goto(invite);
  await expect(page.getByRole("status")).toHaveText("you are invited on stage");
  return page;
}

test("before joining, a guest sees their camera, a choice of devices and a level meter", async ({
  page,
  browser,
}) => {
  const invite = await makeInvite(page);
  const guestPage = await plainGuest(browser, invite);

  // The camera plays, both selects list a device, and the meter moves with the fake microphone.
  const preview = guestPage.locator(".setup .preview video");
  await expect
    .poll(() => preview.evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThan(0);
  await expect(camera(guestPage).locator("option")).not.toHaveCount(0);
  await expect(microphone(guestPage).locator("option")).not.toHaveCount(0);
  const meter = guestPage.getByLabel("Microphone level");
  // The fake microphone beeps now and then, so look at every frame until one shows.
  await meter.evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const look = () =>
          Number(el.getAttribute("data-level")) > 0 ? resolve() : requestAnimationFrame(look);
        look();
      }),
    undefined,
    { timeout: 20_000 },
  );

  // Nothing is joined yet: no tile, and Join waits for the name.
  await expect(guestPage.locator("figure")).toHaveCount(0);
  await expect(guestPage.getByRole("status")).toHaveText("you are invited on stage");

  // A chosen device is remembered for the next visit.
  const chosen = (await microphone(guestPage).locator("option").last().getAttribute("value")) ?? "";
  await microphone(guestPage).selectOption(chosen);
  await expect
    .poll(() => guestPage.evaluate(() => localStorage.getItem("zaal-stage-microphone")))
    .toBe(chosen);
  // Chromium's fake devices get new ids on each load, so the remembered one is gone after a
  // reload: the setup falls back to a device that exists and the picture still plays.
  await guestPage.reload();
  await expect
    .poll(() => preview.evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThan(0);
  await expect(microphone(guestPage).locator("option")).not.toHaveCount(0);
  await expect(microphone(guestPage)).not.toHaveValue("");

  // A camera id that was never there falls back the same way.
  await guestPage.evaluate(() => localStorage.setItem("zaal-stage-camera", "no-such-camera"));
  await guestPage.reload();
  await expect
    .poll(() => preview.evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThan(0);
  await expect(camera(guestPage).locator("option")).not.toHaveCount(0);
  await expect(camera(guestPage)).not.toHaveValue("no-such-camera");
});

test("a guest can join with the microphone muted and the camera off", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const invite = await makeInvite(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await setup(browser, invite, "guest_b");

  const mute = b.getByRole("button", { name: "Mute microphone" });
  const off = b.getByRole("button", { name: "Turn camera off" });
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await mute.click();
  await off.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(off).toHaveAttribute("aria-pressed", "true");
  // The meter reads nothing while the microphone is muted.
  await expect(b.getByLabel("Microphone level")).toHaveAttribute("data-level", "0");
  await b.getByRole("button", { name: "Go on stage" }).click();
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);

  // The other guest sees a muted microphone and a camera that is off, on a tile that is there.
  const tile = tileOf(a, "guest_b");
  await expect(tile).toHaveCount(1);
  await expect(tile).toHaveAttribute("data-muted", "true");
  await expect(tile).toHaveAttribute("data-camera", "off");
  await expect(tile.locator(".away")).toHaveText("guest_b");
  await expect(tile).toContainText("camera off, microphone muted");
  await expect(tile.locator("audio")).toHaveCount(1);
  await expect(tile.locator("video")).toHaveCount(1);

  // In the room the same buttons are pressed, and they undo it.
  await expect(b.getByRole("button", { name: "Mute microphone" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(b.getByRole("button", { name: "Turn camera off" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await b.getByRole("button", { name: "Mute microphone" }).click();
  await b.getByRole("button", { name: "Turn camera off" }).click();
  await expect(tile).not.toHaveAttribute("data-muted", "true");
  await sees(a, "guest_b (guest)");
  await expect(tile).toHaveAttribute("data-camera", "on");
});

test("in the room a guest mutes, turns the camera off and on, and the others see it", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const invite = await makeInvite(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await guest(browser, invite, "guest_b");
  await sees(a, "guest_b (guest)");
  const tile = tileOf(a, "guest_b");

  const mute = b.getByRole("button", { name: "Mute microphone" });
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(tile).toHaveAttribute("data-muted", "true");
  // Muting keeps the track published: the tile and its sound element stay.
  await expect(tile.locator("audio")).toHaveCount(1);
  await expect(b.locator("figure.local")).toHaveAttribute("data-muted", "true");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect(tile).not.toHaveAttribute("data-muted", "true");

  const off = b.getByRole("button", { name: "Turn camera off" });
  await off.click();
  await expect(off).toHaveAttribute("aria-pressed", "true");
  await expect(tile).toHaveAttribute("data-camera", "off");
  await expect(tile.locator(".away")).toHaveText("guest_b");
  await expect(a.locator("figure:not(.local)")).toHaveCount(1);
  await expect(b.locator("figure.local .away")).toHaveText("guest_b");
  await off.click();
  await expect(off).toHaveAttribute("aria-pressed", "false");
  await expect(tile).toHaveAttribute("data-camera", "on");
  await expect(tile.locator(".away")).toHaveCount(0);
  await sees(a, "guest_b (guest)");
});

test("in the room a guest switches camera and microphone without leaving", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const invite = await makeInvite(page);
  const a = await guest(browser, invite, "guest_a");
  // Chromium's own fake devices, which a switch can reopen; the canvas camera of `guest` cannot.
  const b = await plainGuest(browser, invite);
  await b.getByLabel("Your name").fill("guest_b");
  await b.getByRole("button", { name: "Go on stage" }).click();
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);
  await sees(a, "guest_b (guest)");

  for (const [select, key] of [
    [microphone(b), "zaal-stage-microphone"],
    [camera(b), "zaal-stage-camera"],
  ] as const) {
    await expect(select.locator("option")).not.toHaveCount(0);
    const chosen = (await select.locator("option").last().getAttribute("value")) ?? "";
    await select.selectOption(chosen);
    // Chromium has one fake camera, so choosing it again changes nothing and stores nothing.
    if ((await select.locator("option").count()) > 1) {
      await expect.poll(() => b.evaluate((k) => localStorage.getItem(k), key)).toBe(chosen);
    }
    // Still on stage, still published, and the other guest still sees and hears them.
    await expect(b.getByRole("status")).toHaveText(/^on stage in /);
    await expect(b.getByRole("button", { name: "Leave" })).toBeVisible();
    await expect(select).toHaveValue(chosen);
    await sees(a, "guest_b (guest)");
  }
  // The controls still work after a switch.
  await b.getByRole("button", { name: "Mute microphone" }).click();
  await expect(tileOf(a, "guest_b")).toHaveAttribute("data-muted", "true");
});

/** Makes the browser answer a getUserMedia call for the listed kinds with this error. */
const refuse = (errorName: string, kinds: ("audio" | "video")[]) => `
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.refusing = true;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (window.refusing && ${JSON.stringify(kinds)}.some((k) => c?.[k])) {
      throw new DOMException("refused", ${JSON.stringify(errorName)});
    }
    return real(c);
  };`;

test("when the browser refuses the devices, the setup says what to do and Try again works", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const invite = await makeInvite(page);
  const b = await setup(
    browser,
    invite,
    "guest_b",
    new Function(refuse("NotAllowedError", ["audio", "video"])) as () => void,
  );

  const join = b.getByRole("button", { name: "Go on stage" });
  await expect(b.locator(".setup-reason")).toContainText("blocked");
  await expect(b.locator(".setup-reason")).toContainText("site settings");
  await expect(join).toBeDisabled();
  await expect(b.getByRole("button", { name: "Try again" })).toBeVisible();

  await b.evaluate(() => {
    (window as unknown as { refusing: boolean }).refusing = false;
  });
  await b.getByRole("button", { name: "Try again" }).click();
  await expect(join).toBeEnabled();
  await join.click();
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);
});

test("with a microphone and no camera a guest joins with audio only", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const invite = await makeInvite(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await setup(
    browser,
    invite,
    "guest_b",
    new Function(refuse("NotFoundError", ["video"])) as () => void,
  );

  await expect(b.locator(".setup-reason")).toContainText("No camera was found");
  await expect(b.locator(".setup-reason")).toContainText("audio only");
  await expect(b.getByRole("button", { name: "Turn camera off" })).toHaveCount(0);
  await b.getByRole("button", { name: "Go on stage" }).click();
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);

  const tile = tileOf(a, "guest_b");
  await expect(tile).toHaveCount(1);
  await expect(tile.locator("audio")).toHaveCount(1);
  await expect(tile).toHaveAttribute("data-camera", "off");
  // There is no camera to turn off in the room either.
  await expect(b.getByRole("button", { name: "Turn camera off" })).toHaveCount(0);
  await expect(b.getByRole("button", { name: "Mute microphone" })).toBeVisible();
});

/** A signed-up streamer with an invite, whose own page is in their room. */
async function hostOnStage(page: Page) {
  const name = `st_${unique()}`;
  await signUp(page, name, "streamer");
  const made = (await page.request
    .post(`${control.webUrl}/api/stage/invites`, { data: {} })
    .then((r) => r.json())) as { invite_url: string };
  await page.goto(`${control.webUrl}/stage.html`);
  await expect(page.getByRole("status")).toHaveText(`signed in as ${name}`);
  await page.getByRole("button", { name: "Join my stage" }).click();
  await page.getByRole("button", { name: "Go on stage" }).click();
  await expect(page.getByRole("status")).toHaveText(`on stage in ${name.toLowerCase()}`);
  return { name, room: name.toLowerCase(), invite: made.invite_url };
}

/** The identity LiveKit knows a guest by, from the tile the host sees. */
const identityOf = async (host: Page, name: string) =>
  (await tileOf(host, name).getAttribute("data-identity")) ?? "";

test("the host mutes a guest, who is told, can unmute, and the others are unaffected", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { invite } = await hostOnStage(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await guest(browser, invite, "guest_b");
  await expect(tileOf(page, "guest_a")).toHaveCount(1);
  await expect(tileOf(page, "guest_b")).toHaveCount(1);

  // Each guest's tile has Mute and Remove, named for the guest; nothing else has any.
  const tile = tileOf(page, "guest_b");
  const mute = page.getByRole("button", { name: "Mute guest_b" });
  await expect(page.getByRole("button", { name: "Remove guest_b" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mute guest_a" })).toBeVisible();
  await expect(page.locator("figure.local .host-actions")).toHaveCount(0);
  await expect(page.locator(".host-actions")).toHaveCount(2);
  // Guests have none, on anyone's tile.
  await expect(a.locator(".host-actions")).toHaveCount(0);
  await expect(b.locator(".host-actions")).toHaveCount(0);
  await expect(b.getByRole("button", { name: /^(Mute|Remove) guest_/ })).toHaveCount(0);

  // Reached and pressed from the keyboard.
  await mute.focus();
  await expect(mute).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText("muted guest_b's microphone");

  // The guest is told why, and their own button shows it; the host, the other guest and
  // the muted guest's own page all show the tile muted.
  await expect(b.getByRole("status")).toHaveText("The host muted your microphone");
  await expect(b.getByRole("button", { name: "Mute microphone" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(tile).toHaveAttribute("data-muted", "true");
  await expect(tileOf(a, "guest_b")).toHaveAttribute("data-muted", "true");
  await expect(b.locator("figure.local")).toHaveAttribute("data-muted", "true");
  await expect(mute).toBeDisabled();
  // The track stays published, and the other guest, and the guests' view of the host, are as before.
  await expect(tile.locator("audio")).toHaveCount(1);
  await expect(tileOf(page, "guest_a")).not.toHaveAttribute("data-muted", "true");
  await expect(tileOf(b, "guest_a")).not.toHaveAttribute("data-muted", "true");
  await expect(tileOf(a, "guest_b")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Mute guest_a" })).toBeEnabled();

  // As on a call, the guest can unmute themselves, and the host sees it.
  await b.getByRole("button", { name: "Mute microphone" }).click();
  await expect(tile).not.toHaveAttribute("data-muted", "true");
  await expect(mute).toBeEnabled();
  // A guest muting themselves is not the host's doing, so nothing says so.
  await a.getByRole("button", { name: "Mute microphone" }).click();
  await expect(tileOf(page, "guest_a")).toHaveAttribute("data-muted", "true");
  await expect(a.getByRole("status")).toHaveText(/^on stage in /);
});

test("the host removes a guest after confirming: they are told why and the invite stops working", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { room, invite } = await hostOnStage(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await guest(browser, invite, "guest_b");
  await expect(tileOf(page, "guest_a")).toHaveCount(1);
  await expect(tileOf(page, "guest_b")).toHaveCount(1);
  await expect(tileOf(a, "guest_b")).toHaveCount(1);

  // Remove asks first, and says what else it does. Cancel changes nothing.
  const remove = page.getByRole("button", { name: "Remove guest_b" });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Remove guest_b from the stage?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("the invite link they used stops working for everyone");
  await expect(dialog).toContainText("Other guests on stage stay");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  await expect(tileOf(page, "guest_b")).toHaveCount(1);
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);
  // Escape cancels as well.
  await remove.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(tileOf(page, "guest_b")).toHaveCount(1);

  const gone = await identityOf(page, "guest_b");
  await remove.click();
  await dialog.getByRole("button", { name: "Remove guest_b" }).click();
  await expect(page.getByRole("status")).toHaveText("removed guest_b from the stage");
  await expect(tileOf(page, "guest_b")).toHaveCount(0);

  // The guest sees why, not the plain "left the stage", and has no setup to go through again.
  await expect(b.getByRole("status")).toHaveText("The host removed you from the stage");
  await expect(b.locator("figure")).toHaveCount(0);
  await expect(b.getByLabel("Your name")).toHaveCount(0);
  await expect(b.getByText("Ask the host for a new invite link")).toBeVisible();
  // The other guest and the host are still on stage and see each other.
  await expect(tileOf(page, "guest_a")).toHaveCount(1);
  await expect(a.locator("figure:not(.local)")).toHaveCount(1);
  await expect(a.getByRole("status")).toHaveText(/^on stage in /);
  await expect(a.locator("figure:not(.local)", { hasText: `${room} (streamer)` })).toHaveCount(1);

  // The same link no longer admits anyone, the removed guest or a new one.
  const hash = new URL(invite).hash.slice("#invite=".length);
  const late = await b.request.post(`${control.webUrl}/api/stage/join`, {
    data: { invite: hash, name: "guest_b" },
  });
  expect(late.status()).toBe(403);
  await b.reload();
  await expect(b.getByRole("status")).toHaveText("you are invited on stage");
  await b.getByLabel("Your name").fill("guest_b");
  await b.getByRole("button", { name: "Go on stage" }).click();
  await expect(b.getByRole("status")).toHaveText("this invite is unknown, revoked or expired");
  await expect(b.locator("figure")).toHaveCount(0);

  // The removed identity is not in the room, so the host is told so, and nothing else changes.
  const again = await page.request.delete(
    `${control.webUrl}/api/stage/rooms/${room}/guests/${gone}`,
  );
  expect(again.status()).toBe(404);
  await expect(tileOf(page, "guest_a")).toHaveCount(1);
});

test("only the host of a room can mute or remove its guests", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { room, invite } = await hostOnStage(page);
  const a = await guest(browser, invite, "guest_a");
  const b = await guest(browser, invite, "guest_b");
  await expect(tileOf(page, "guest_a")).toHaveCount(1);
  await expect(tileOf(page, "guest_b")).toHaveCount(1);
  const target = await identityOf(page, "guest_b");
  const path = `${control.webUrl}/api/stage/rooms/${room}/guests/${target}`;
  const attempts = async (request: Page["request"]) => [
    (await request.post(`${path}/mute`)).status(),
    (await request.delete(path)).status(),
  ];

  // A guest has no account, and so no session.
  expect(await attempts(a.request)).toEqual([401, 401]);
  // A signed-in viewer, another streamer and an admin are refused: it is not their room.
  for (const role of ["viewer", "streamer", "admin"]) {
    const context = await browser.newContext();
    const other = await context.newPage();
    await signUp(other, `${role.slice(0, 2)}_${unique()}`, role);
    expect(await attempts(other.request), role).toEqual([403, 403]);
    await context.close();
  }
  // The host cannot target themselves or the mixer, whatever the route is given.
  const host = (await page.locator("figure.local").getAttribute("data-identity")) ?? "";
  expect(host).toMatch(/^user-/);
  for (const identity of ["compositor", host]) {
    const other = `${control.webUrl}/api/stage/rooms/${room}/guests/${identity}`;
    expect((await page.request.delete(other)).status(), identity).toBe(400);
    expect((await page.request.post(`${other}/mute`)).status(), identity).toBe(400);
  }
  // A request from another site is refused too.
  const cross = await page.request.delete(path, { headers: { Origin: "https://evil.example" } });
  expect(cross.status()).toBe(403);

  // Nothing changed: both guests are on stage, unmuted, and the invite still works.
  await expect(tileOf(page, "guest_b")).toHaveCount(1);
  await expect(tileOf(page, "guest_b")).not.toHaveAttribute("data-muted", "true");
  await expect(tileOf(page, "guest_a")).not.toHaveAttribute("data-muted", "true");
  await expect(b.getByRole("status")).toHaveText(/^on stage in /);
  const hash = new URL(invite).hash.slice("#invite=".length);
  const join = await page.request.post(`${control.webUrl}/api/stage/join`, {
    data: { invite: hash, name: "guest_c" },
  });
  expect(join.status()).toBe(200);
});
