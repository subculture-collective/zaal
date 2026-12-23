import { type Browser, expect, type Page, test } from "@playwright/test";
import { Centrifuge } from "centrifuge";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { closeGroup, openGroup, openSettings } from "./settings-menu.ts";
import { chat, control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

// One pixel that is red, then blue, for ever.
const blinking =
  "R0lGODlhAQABAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAAAICTAEAOw==";

async function open(browser: Browser): Promise<Page> {
  // A fixed locale, so that the hour cycle the times default to does not depend on the machine.
  return (await browser.newContext({ locale: "en-US" })).newPage();
}

/** Signs up a new account and joins a stream's chat with it. */
async function join(browser: Browser, broadcast: string, name: string, role?: string) {
  const page = await open(browser);
  await signUp(page, name, role);
  await page.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await expect(page.getByRole("status")).toHaveText(`joined chat:${broadcast} as ${name}`);
  return page;
}

/** Opens a stream's chat without signing in. */
async function watch(browser: Browser, broadcast: string) {
  const page = await open(browser);
  await page.goto(`/chat.html?broadcast=${broadcast}`);
  await expect(page.getByRole("status")).toHaveText(`reading chat:${broadcast}; sign in to send`);
  return page;
}

/** Sends from one page and returns the milliseconds until the other page shows the message. */
async function deliveryTime(from: Page, to: Page, text: string): Promise<number> {
  // Both pages read the same machine's clock.
  await to.evaluate((expected) => {
    const log = document.querySelector("#log");
    if (!log) throw new Error("no chat log");
    const arrival = new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!log.textContent?.includes(expected)) return;
        observer.disconnect();
        resolve(Date.now());
      });
      observer.observe(log, { childList: true });
    });
    Object.assign(window, { arrival });
  }, text);

  await from.getByLabel("Message", { exact: true }).fill(text);
  const sent = await from.evaluate(() => {
    const at = Date.now();
    document.querySelector<HTMLFormElement>("#send")?.requestSubmit();
    return at;
  });
  const arrived = await to.evaluate(
    () => (window as unknown as { arrival: Promise<number> }).arrival,
  );
  return arrived - sent;
}

/** Makes a chat call as the account signed in on the page. */
async function rpcAs(page: Page, method: string, data: Record<string, unknown>): Promise<void> {
  const { token } = await page.evaluate(async () => (await fetch("/api/chat/token")).json());
  const client = new Centrifuge(chat.gatewayUrl, { token });
  client.connect();
  try {
    await client.rpc(method, data);
  } finally {
    client.disconnect();
  }
}

/** The account ID of the account signed in on the page, from its chat token. */
async function accountId(page: Page): Promise<string> {
  const { token } = await page.evaluate(async () => (await fetch("/api/chat/token")).json());
  const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(payload, "base64").toString()).sub;
}

/** The colour of the first name in the log. */
function nameColor(page: Page): Promise<string> {
  const name = page.locator(".chat-user").first();
  return name.evaluate((element) => getComputedStyle(element).color);
}

/** Types a message and presses Send. */
async function type(page: Page, text: string): Promise<void> {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

/**
 * Replies, in a channel whose log has two messages: the quote, a click on it, and the parent's
 * deletion.
 */
async function checkReplies(
  broadcast: string,
  { alice, bob, moderator, guest }: Record<"alice" | "bob" | "moderator" | "guest", Page>,
  parentName: string,
): Promise<void> {
  const items = guest.getByRole("listitem");
  const answer = bob.getByRole("button", { name: `Reply to ${parentName}` });
  await type(alice, "who is here?");
  await answer.click();
  await expect(bob.locator(".chat-replying")).toContainText("who is here?");
  await expect(bob.getByLabel("Message", { exact: true })).toBeFocused();
  await type(bob, "me");
  await expect(bob.locator(".chat-replying")).toHaveCount(0);
  const quote = guest.locator(".chat-quote");
  await expect(quote).toHaveText(`↩ ${parentName}: who is here?`);
  await expect(guest.getByRole("button", { name: /^Reply to/ })).toHaveCount(0);

  // A click on the quote finds the parent and flashes it.
  await quote.click();
  expect(await items.nth(2).evaluate((row) => row.getAnimations().length)).toBe(1);

  // Deleting the parent empties the quote, live and after a reload, and keeps a reply back.
  await answer.click();
  const id = await items.nth(2).getAttribute("data-id");
  await rpcAs(moderator, "chat:delete", { channel: `chat:${broadcast}`, id });
  await expect(quote).toHaveText(`↩ ${parentName}: deleted`);
  await type(bob, "too late");
  await expect(bob.getByRole("alert")).toHaveText(
    "Not sent: the message you are replying to is gone",
  );
  await expect(bob.getByLabel("Message", { exact: true })).toHaveValue("too late");
  await expect(bob.locator(".chat-replying")).toBeVisible();
  await bob.getByRole("button", { name: "Cancel reply" }).click();
  await bob.getByRole("button", { name: "Send" }).click();
  // The parent stays as a placeholder until a reload.
  await expect(items).toHaveText([
    /: hello alice$/,
    /: from the mod$/,
    /: message deleted$/,
    /: me$/,
    /: too late$/,
  ]);
  for (const page of [guest, alice, bob]) await page.reload();
  await expect(items).toHaveText([/: hello alice$/, /: from the mod$/, /: me$/, /: too late$/]);
  await expect(quote).toHaveText(`↩ ${parentName}: deleted`);
}

test("accounts chat in a stream's channel, guests read it, and moderators delete", async ({
  browser,
}) => {
  // A channel and accounts of its own, so earlier runs' history does not show up.
  const run = unique();
  // Alice's own channel, so that its chat has her emote.
  const broadcast = `alice_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`, "streamer");
  const added = await alice.request.post(`${control.webUrl}/api/channels/alice_${run}/emotes`, {
    data: { code: "Blink", image: blinking },
  });
  expect(added.status()).toBe(201);
  const bob = await join(browser, broadcast, `bob_${run}`);

  const there = await deliveryTime(alice, bob, "hello bob");
  const back = await deliveryTime(bob, alice, "hello alice");
  console.log(`chat delivery between two browsers: ${there} ms and ${back} ms`);
  expect(there).toBeLessThan(500);
  expect(back).toBeLessThan(500);

  const guest = await watch(browser, broadcast);
  await expect(guest.getByLabel("Message", { exact: true })).toBeDisabled();
  const items = guest.getByRole("listitem");
  await expect(items).toHaveText([/alice_\w+: hello bob$/, /bob_\w+: hello alice$/]);
  for (const item of await items.all()) {
    await expect(item).toHaveAttribute("data-received-at", /^\d{13}$/);
  }

  const moderator = await join(browser, broadcast, `mod_${run}`, "moderator");
  const id = await items.first().getAttribute("data-id");
  await rpcAs(moderator, "chat:delete", { channel: `chat:${broadcast}`, id });
  const late = await watch(browser, broadcast);
  // Pages that had the message on screen keep a placeholder, which a reload drops.
  await expect(late.getByRole("listitem")).toHaveText([/bob_\w+: hello alice$/]);
  for (const page of [bob, guest]) {
    await expect(page.getByRole("listitem")).toHaveText([
      /alice_\w+: message deleted$/,
      /bob_\w+: hello alice$/,
    ]);
  }
  // The channel owner and platform moderator both see the deleted text.
  for (const page of [alice, moderator]) {
    await expect(page.getByRole("listitem").first()).toHaveText(
      /alice_\w+: hello bob \(deleted\)$/,
    );
  }
  for (const page of [alice, bob, guest, moderator]) {
    await page.reload();
    await expect(page.getByRole("listitem")).toHaveText([/bob_\w+: hello alice$/]);
  }

  // Roles show as badges, and a name has one colour on every page and after a reload.
  await type(moderator, "from the mod");
  await expect(items).toHaveText([/: hello alice$/, /: from the mod$/]);
  await expect(items.first().getByRole("img")).toHaveCount(0);
  await expect(items.last().getByRole("img", { name: "Moderator" })).toBeVisible();
  const seen = await nameColor(guest);
  // Not the text's own colour, so the token resolved.
  expect(seen).not.toBe(await items.first().evaluate((row) => getComputedStyle(row).color));
  expect(await nameColor(bob)).toBe(seen);
  await guest.reload();
  await expect(items).toHaveCount(2);
  expect(await nameColor(guest)).toBe(seen);

  await checkReplies(broadcast, { alice, bob, moderator, guest }, `alice_${run}`);

  // A message that names a viewer is highlighted for them, and not for its sender or a guest.
  // Known shortcodes show as emoji, and the channel's codes as its emotes.
  await type(alice, `@BOB_${run} meet @alice_${run} :fire: :no_such_emoji: Blink Blink123`);
  await expect(bob.locator("li.mentions-viewer")).toHaveCount(1);
  // Besides Bob's reply to her.
  await expect(alice.getByRole("listitem")).toHaveCount(5);
  await expect(alice.locator("li.mentions-viewer")).toHaveText([/: me$/]);
  await expect(items).toHaveCount(5);
  await expect(guest.locator("li.mentions-viewer")).toHaveCount(0);
  const row = guest.getByRole("listitem").last();
  await expect(row).toContainText("🔥 :no_such_emoji:  Blink123");
  const emote = row.getByRole("img", { name: "Blink" });
  await expect(emote).toHaveAttribute("title", "Blink");
  await expect(emote).toHaveAttribute("src", /^\/api\/emotes\//);

  // With reduced motion, an animated emote stands on its first frame, red.
  await guest.emulateMedia({ reducedMotion: "reduce" });
  const still = row.locator("canvas.chat-emote");
  await expect
    .poll(() =>
      still.evaluate((canvas: HTMLCanvasElement) => [
        ...(canvas.getContext("2d")?.getImageData(0, 0, 1, 1).data ?? []),
      ]),
    )
    .toEqual([255, 0, 0, 255]);

  // An image that does not load leaves its code.
  await guest.emulateMedia({ reducedMotion: "no-preference" });
  await guest.route("**/api/emotes/**", (route) => route.abort());
  await guest.reload();
  await expect(row).toContainText("🔥 :no_such_emoji: Blink Blink123");
  await expect(row.getByRole("img", { name: "Blink" })).toHaveCount(0);

  for (const page of [alice, bob, guest, moderator, late]) await page.context().close();
});

test("the send box says why a message cannot go out, and keeps it", async ({ browser }) => {
  const run = unique();
  const broadcast = `rules-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const name = `alice_${run}`;
  const alice = await join(browser, broadcast, name);
  const moderator = await join(browser, broadcast, `mod_${run}`, "moderator");
  // A second tab of the same account, which has not sent anything itself.
  const tab = await alice.context().newPage();
  await tab.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await expect(tab.getByRole("status")).toHaveText(`joined ${channel} as ${name}`);
  const blocked = (page: Page) => page.locator("#blocked");
  const send = (page: Page) => page.getByRole("button", { name: "Send" });

  // Slow mode shows as it is turned on, and counts down after a message.
  await rpcAs(moderator, "chat:slow", { channel, seconds: 30 });
  await expect(alice.locator(".chat-rule")).toHaveText("Slow mode: one message every 30s.");
  await type(alice, "first");
  await expect(blocked(alice)).toHaveText(/^Slow mode: you can send again in \d+s\.$/);
  await expect(send(alice)).toBeDisabled();
  await expect(alice.getByRole("listitem")).toHaveText([/: first$/]);

  // The other tab learns of the wait from the service, and keeps the draft.
  await type(tab, "second");
  await expect(tab.getByRole("alert")).toHaveText(
    /^Slow mode: one message every 30s; try again in \d+s\.$/,
  );
  await expect(tab.getByLabel("Message", { exact: true })).toHaveValue("second");
  // Joining again shows the wait before sending.
  await tab.reload();
  await expect(blocked(tab)).toHaveText(/^Slow mode: you can send again in \d+s\.$/);

  await rpcAs(moderator, "chat:slow", { channel, seconds: 0 });
  await expect(blocked(alice)).toHaveCount(0);
  await expect(alice.locator(".chat-rule")).toHaveCount(0);

  // A blocked word is refused with its own message.
  await type(alice, "an e2eblockedword here");
  await expect(alice.getByRole("alert")).toHaveText(/blocked word/);
  await expect(alice.getByLabel("Message", { exact: true })).toHaveValue("an e2eblockedword here");

  // A time-out and a ban stop sending at once, and lifting them starts it again.
  const user = await accountId(alice);
  await rpcAs(moderator, "chat:timeout", { channel, user_id: user, seconds: 120 });
  await expect(blocked(alice)).toHaveText(/^You are timed out for another (2m|1m \d+s)\.$/);
  await expect(send(alice)).toBeDisabled();
  // What she said before it leaves the log, her own screen too.
  await expect(alice.getByRole("listitem")).toHaveText([/: message deleted$/]);
  await rpcAs(moderator, "chat:ban", { channel, user_id: user });
  await expect(blocked(alice)).toHaveText("You are banned from this channel.");
  await expect(alice.getByLabel("Message", { exact: true })).toBeDisabled();
  await rpcAs(moderator, "chat:unban", { channel, user_id: user });
  await expect(blocked(alice)).toHaveCount(0);
  await type(alice, "back");
  // Lifting them does not bring her earlier message back.
  await expect(alice.getByRole("listitem")).toHaveText([/: message deleted$/, /: back$/]);

  for (const page of [alice, moderator]) await page.context().close();
});

test("a draft survives a reload, and Up recalls sent messages", async ({ browser }) => {
  const run = unique();
  const broadcast = `drafts-${run}.hang`;
  const page = await join(browser, broadcast, `drafts_${run}`);
  const box = page.getByLabel("Message", { exact: true });

  await box.fill("half a thought");
  await page.reload();
  await expect(page.getByRole("status")).toHaveText(`joined chat:${broadcast} as drafts_${run}`);
  await expect(box).toHaveValue("half a thought");

  await box.fill("one");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await box.fill("two");
  await box.press("Enter");
  await expect(page.getByRole("listitem")).toHaveText([/: one$/, /: two$/]);
  await page.reload();
  await expect(box).toBeEnabled();
  await expect(box).toHaveValue("");

  await box.press("ArrowUp");
  await expect(box).toHaveValue("two");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("one");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("two");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("");

  await page.context().close();
});

test("the picker puts an emote and an emoji into the send box, and remembers them", async ({
  browser,
}) => {
  const run = unique();
  const name = `alice_${run}`;
  const broadcast = `${name}.hang`;
  const alice = await join(browser, broadcast, name, "streamer");
  const added = await alice.request.post(`${control.webUrl}/api/channels/${name}/emotes`, {
    data: { code: "Blink", image: blinking },
  });
  expect(added.status()).toBe(201);
  // The page reads the channel's emotes when it opens.
  await alice.reload();
  await expect(alice.getByRole("status")).toHaveText(`joined chat:${broadcast} as ${name}`);

  const box = alice.getByLabel("Message", { exact: true });
  const open = alice.getByRole("button", { name: "Emoji and emotes" });
  const picker = alice.getByRole("dialog", { name: "Emoji and emotes" });
  const search = picker.getByRole("searchbox", { name: "Search emoji and emotes" });
  await box.fill("hello");
  await open.click();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(search).toBeFocused();

  // Search finds an emote by its code, and a click puts it in at the cursor, as a word.
  await search.fill("blin");
  await picker.getByRole("button", { name: "Blink", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("hello Blink ");

  // It finds an emoji by a keyword of its name, and Escape closes the picker with the focus back.
  await open.click();
  await search.fill("flame");
  await picker.getByRole("button", { name: "fire", exact: true }).click();
  await expect(box).toHaveValue("hello Blink 🔥");
  await open.click();
  await alice.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(box).toBeFocused();

  // Both come back as recent picks, newest first, from localStorage.
  await alice.reload();
  await open.click();
  await expect(picker.getByRole("heading", { name: "Recent" })).toBeVisible();
  const recent = picker.getByRole("heading", { name: "Recent" }).locator("xpath=..");
  await expect(recent.getByRole("button")).toHaveText(["🔥", ""]);
  await expect(recent.getByRole("button", { name: "Blink", exact: true })).toBeVisible();
  // The keyboard reaches a pick from the search: Down, then Enter.
  await search.fill("fire");
  await search.press("ArrowDown");
  await expect(picker.getByRole("button", { name: "fire", exact: true })).toBeFocused();
  await alice.keyboard.press("Enter");
  await expect(box).toHaveValue("hello Blink 🔥🔥");
  expect(await alice.evaluate(() => localStorage.getItem("zaal-chat-recent"))).toBe(
    JSON.stringify([
      { kind: "emoji", value: "🔥" },
      { kind: "emote", value: "Blink" },
    ]),
  );

  // Sending shows both in the log.
  await box.press("Enter");
  const row = alice.getByRole("listitem").last();
  await expect(row).toContainText("🔥🔥");
  await expect(row.getByRole("img", { name: "Blink" })).toBeVisible();

  // It stays inside the chat column at its narrowest, and on a phone.
  for (const width of [260, 390]) {
    await alice.setViewportSize({ width, height: 640 });
    await open.click();
    const frame = await picker.boundingBox();
    expect(frame?.x).toBeGreaterThanOrEqual(0);
    expect((frame?.x ?? 0) + (frame?.width ?? 0)).toBeLessThanOrEqual(width);
    expect(frame?.y).toBeGreaterThanOrEqual(0);
    await alice.keyboard.press("Escape");
  }

  // A message cannot pass the limit: a pick that would not fit is refused, and says so.
  await box.fill("x".repeat(500));
  await open.click();
  await search.fill("fire");
  await picker.getByRole("button", { name: "fire", exact: true }).click();
  await expect(picker).toContainText("No room");
  await expect(box).toHaveValue("x".repeat(500));

  await alice.context().close();
});

test("Tab completes names, emoji and emotes without sending, and cycles through them", async ({
  browser,
}) => {
  const run = unique();
  const name = `alice_${run}`;
  const broadcast = `${name}.hang`;
  const alice = await join(browser, broadcast, name, "streamer");
  const added = await alice.request.post(`${control.webUrl}/api/channels/${name}/emotes`, {
    data: { code: "Blink", image: blinking },
  });
  expect(added.status()).toBe(201);
  const bob = await join(browser, broadcast, `bob_${run}`);
  await type(bob, "hi all");
  const bea = await join(browser, broadcast, `bea_${run}`);
  await type(bea, "me too");
  await alice.reload();
  await expect(alice.getByRole("listitem")).toHaveText([/: hi all$/, /: me too$/]);

  const box = alice.getByLabel("Message", { exact: true });
  const options = alice.getByRole("option");
  const items = alice.getByRole("listitem");

  // "@" and letters suggest those who spoke, as a combobox; Tab puts one in and the box keeps
  // going. The list stays open, so that Tab can go on to the next.
  await box.fill("@bo");
  await expect(box).toHaveRole("combobox");
  await expect(box).toHaveAttribute("aria-expanded", "true");
  await expect(options).toHaveText([`@bob_${run}`]);
  await expect(options).toHaveAttribute("aria-selected", "true");
  await expect(box).toHaveAttribute(
    "aria-activedescendant",
    (await options.getAttribute("id")) ?? "",
  );
  await box.press("Tab");
  await expect(box).toHaveValue(`@bob_${run} `);
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute("aria-expanded", "true");

  // ":" and letters suggest emoji; Enter accepts one and does not send.
  await box.pressSequentially(":fir");
  await expect(options.first()).toHaveAccessibleName("🔥 :fire:");
  await box.press("Enter");
  await expect(box).toHaveValue(`@bob_${run} 🔥 `);
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await expect(items).toHaveCount(2);

  // A bare word suggests emotes but offers them only: Enter still sends what was typed.
  await box.fill("Bl");
  await expect(options).toHaveText(["Blink"]);
  await expect(options).toHaveAttribute("aria-selected", "false");
  await expect(box).not.toHaveAttribute("aria-activedescendant", /.+/);
  await box.press("Enter");
  await expect(items).toHaveText([/: hi all$/, /: me too$/, /: Bl$/]);
  // Down chooses, and Enter then accepts; Tab accepts the first.
  await box.fill("Bl");
  await box.press("ArrowDown");
  await expect(options).toHaveAttribute("aria-selected", "true");
  await box.press("Enter");
  await expect(box).toHaveValue("Blink ");
  await expect(items).toHaveCount(3);
  await box.fill("Bl");
  await box.press("Tab");
  await expect(box).toHaveValue("Blink ");

  // Escape closes the list before it cancels a reply. Tab moves on when nothing is offered.
  await alice.getByRole("button", { name: `Reply to bob_${run}` }).click();
  await box.fill("@bo");
  await expect(options).toHaveCount(1);
  await box.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(alice.locator(".chat-replying")).toBeVisible();
  await box.press("Escape");
  await expect(alice.locator(".chat-replying")).toHaveCount(0);
  await box.fill("nothing to complete");
  await box.press("Tab");
  await expect(box).not.toBeFocused();

  // With several, Tab goes on to the next and Shift+Tab back, around the list. The latest speaker
  // comes first. Enter then sends what the box holds.
  await box.fill("@b");
  await expect(options).toHaveText([`@bea_${run}`, `@bob_${run}`]);
  await box.press("Tab");
  await expect(box).toHaveValue(`@bea_${run} `);
  await box.press("Tab");
  await expect(box).toHaveValue(`@bob_${run} `);
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await box.press("Tab");
  await expect(box).toHaveValue(`@bea_${run} `);
  await box.press("Shift+Tab");
  await expect(box).toHaveValue(`@bob_${run} `);
  await expect(box).toBeFocused();
  await box.press("Enter");
  await expect(items).toHaveCount(4);
  await expect(items.last()).toContainText(`@bob_${run}`);
  await expect(box).toHaveValue("");

  // A completion that would pass 500 characters is not made.
  await box.fill(`${"x".repeat(496)} @bo`);
  await expect(options).toHaveCount(1);
  await box.press("Tab");
  await expect(box).toHaveValue(`${"x".repeat(496)} @bo`);

  // The list stays inside the narrowest column and a phone.
  for (const width of [260, 390]) {
    await alice.setViewportSize({ width, height: 640 });
    await box.fill("@bo");
    const frame = await alice.getByRole("listbox").boundingBox();
    expect(frame?.x).toBeGreaterThanOrEqual(0);
    expect((frame?.x ?? 0) + (frame?.width ?? 0)).toBeLessThanOrEqual(width);
  }

  for (const page of [alice, bob, bea]) await page.context().close();
});

test("an open chat shows an emote added or removed after it opened, within a minute", async ({
  browser,
}) => {
  const run = unique();
  const name = `alice_${run}`;
  const broadcast = `${name}.hang`;
  const alice = await join(browser, broadcast, name, "streamer");
  await type(alice, "hi Blink");
  const guest = await open(browser);
  // The page's own clock, so that a minute passes at once.
  await guest.clock.install();
  await guest.goto(`/chat.html?broadcast=${broadcast}`);
  const rows = guest.getByRole("listitem");
  await expect(rows).toHaveText([/: hi Blink$/]);
  // The streamer's badge is an image too, so the emote is looked for by name.
  const emote = rows.getByRole("img", { name: "Blink" });
  await expect(emote).toHaveCount(0);

  const added = await alice.request.post(`${control.webUrl}/api/channels/${name}/emotes`, {
    data: { code: "Blink", image: blinking },
  });
  expect(added.status()).toBe(201);
  await guest.clock.fastForward(61_000);
  await expect(emote).toBeVisible();

  const removed = await alice.request.delete(`${control.webUrl}/api/channels/${name}/emotes/Blink`);
  expect(removed.status()).toBe(204);
  await guest.clock.fastForward(61_000);
  await expect(emote).toHaveCount(0);
  await expect(rows).toHaveText([/: hi Blink$/]);
  for (const page of [alice, guest]) await page.context().close();
});

test("a name or mention opens a card with the user's latest messages, for guests too", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `card_${run}.hang`;
  const name = `alice_${run}`;
  const alice = await join(browser, broadcast, name);
  for (const text of ["one", "two", "three :fire: https://example.com/x"]) await type(alice, text);
  const bob = await join(browser, broadcast, `bob_${run}`);
  await type(bob, `hello @${name.toUpperCase()}`);

  const guest = await watch(browser, broadcast);
  await expect(guest.getByRole("listitem")).toHaveCount(4);
  await guest.getByRole("button", { name }).first().click();
  const card = guest.getByRole("dialog", { name });
  // Messages read as they do in the log: emoji and links too.
  const three = /three 🔥 https:\/\/example\.com\/x$/;
  await expect(card.getByRole("listitem")).toHaveText([three, /two$/, /one$/]);
  await expect(card.getByRole("link", { name: "https://example.com/x" })).toBeVisible();

  // It opens beside the name, inside the chat column, with the focus in it. Escape closes it and
  // gives the focus back to the name.
  const link = guest.getByRole("button", { name }).first();
  await expect(card).toBeFocused();
  const [at, shown, room] = await Promise.all([
    link.boundingBox(),
    card.boundingBox(),
    guest.locator(".chat-log-box").boundingBox(),
  ]);
  if (!at || !shown || !room) throw new Error("something is not on the page");
  // The log is short and the name at its top, so there is room below it.
  expect(shown.y).toBeGreaterThanOrEqual(at.y + at.height - 1);
  expect(shown.x).toBeGreaterThanOrEqual(room.x - 1);
  expect(shown.x + shown.width).toBeLessThanOrEqual(room.x + room.width + 1);
  await guest.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(link).toBeFocused();

  // A mention finds the account by name, in any letter case.
  await guest.getByRole("button", { name: `@${name.toUpperCase()}` }).click();
  await expect(card.getByRole("listitem")).toHaveText([three, /two$/, /one$/]);
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeHidden();
});

test("chat stays usable while a user's card is open", async ({ browser }) => {
  const run = unique();
  const broadcast = `cardopen_${run}.hang`;
  const name = `alice_${run}`;
  const alice = await join(browser, broadcast, name);
  await type(alice, "first");
  const guest = await watch(browser, broadcast);
  await expect(guest.locator("#log li")).toHaveCount(1);

  await alice.getByRole("button", { name, exact: true }).first().click();
  const card = alice.getByRole("dialog", { name });
  await expect(card.getByRole("listitem")).toHaveText([/first$/]);

  // The log keeps taking messages and the send box works. Escape pressed outside the card leaves
  // it be.
  await type(alice, "second");
  await expect(alice.locator("#log li")).toHaveCount(2);
  await alice.getByLabel("Message", { exact: true }).focus();
  await alice.keyboard.press("Escape");
  await expect(card).toBeVisible();
  await expect(card.getByRole("listitem")).toHaveText([/first$/]);

  // The close button gives the focus back to the name.
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeHidden();
  await expect(alice.getByRole("button", { name, exact: true }).first()).toBeFocused();
  await alice.context().close();
  await guest.context().close();
});

test("the settings menu changes how the log looks, and highlight words work like mentions", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `settings_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`);
  const bob = await join(browser, broadcast, `bob_${run}`);
  await type(bob, "first banana");
  await type(bob, "second");
  const log = alice.locator("#log");
  const rows = alice.getByRole("listitem");
  await expect(rows).toHaveCount(2);

  // Today's look, with colours: times shown, no highlight, names in their colour.
  await expect(alice.locator(".chat-time").first()).toBeVisible();
  await expect(log).toHaveClass(/size-medium/);
  await expect(alice.locator("li.mentions-viewer")).toHaveCount(0);
  const colored = await nameColor(alice);
  expect(colored).not.toBe(await rows.first().evaluate((row) => getComputedStyle(row).color));

  const menu = await openSettings(alice);
  await openGroup(menu, "Appearance");
  await menu.getByLabel("Text size").selectOption("large");
  await menu.getByLabel("Show timestamps").uncheck();
  await menu.getByLabel("Compact rows").check();
  await menu.getByLabel("Alternate row backgrounds").check();
  await menu.getByLabel("Name colours").uncheck();
  await closeGroup(menu, "Appearance");
  await openGroup(menu, "Mentions");
  await menu.getByLabel("Highlight words").fill("Banana, zzz");
  await expect(log).toHaveClass(/size-large/);
  await expect(alice.locator(".chat-time").first()).toBeHidden();
  expect(await nameColor(alice)).toBe(
    await rows.first().evaluate((r) => getComputedStyle(r).color),
  );
  await expect(alice.locator("li.mentions-viewer")).toHaveText([/first banana$/]);
  // Alternate rows differ, and a highlighted one keeps its highlight.
  const background = (index: number) =>
    rows.nth(index).evaluate((row) => getComputedStyle(row).backgroundColor);
  expect(await background(1)).not.toBe("rgba(0, 0, 0, 0)");

  // Escape closes the menu and gives the focus back; the choices outlive a reload.
  await alice.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(alice.getByRole("button", { name: "Chat settings" })).toBeFocused();
  await alice.reload();
  await expect(rows).toHaveCount(2);
  await expect(log).toHaveClass(/size-large/);
  await expect(log).toHaveClass(/compact/);
  await expect(alice.locator("li.mentions-viewer")).toHaveText([/first banana$/]);
  await openSettings(alice);
  await openGroup(menu, "Mentions");
  await expect(menu.getByLabel("Highlight words")).toHaveValue("Banana, zzz");
  await closeGroup(menu, "Mentions");
  await openGroup(menu, "Hidden users");
  await expect(menu.getByText("No one is hidden.")).toBeVisible();
});

test("keyboard shortcuts work from anywhere on the page but not while typing", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `keys_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`);
  const bob = await join(browser, broadcast, `bob_${run}`);
  await alice.setViewportSize({ width: 390, height: 360 });
  for (let n = 1; n <= 14; n++) await type(bob, `line ${n}`);
  const log = alice.locator("#log");
  await expect(log.getByRole("listitem").last()).toContainText("line 14");
  const fromEnd = () =>
    log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  const elsewhere = () => alice.getByRole("heading", { name: "Zaal chat" }).click();
  const box = alice.getByLabel("Message", { exact: true });

  // c moves the focus to the box from elsewhere, without being typed; in the box it types.
  await elsewhere();
  await expect(box).not.toBeFocused();
  await alice.keyboard.press("c");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("");
  await alice.keyboard.press("c");
  await alice.keyboard.press("n");
  await alice.keyboard.press("e");
  await expect(box).toHaveValue("cne");
  await expect(alice.getByRole("dialog", { name: "Emoji and emotes" })).toHaveCount(0);
  await box.fill("");

  // Ctrl and Alt leave the browser's keys alone.
  await elsewhere();
  await alice.keyboard.press("Control+e");
  await alice.keyboard.press("Alt+c");
  await expect(alice.getByRole("dialog", { name: "Emoji and emotes" })).toHaveCount(0);
  await expect(box).not.toBeFocused();

  // + and - change the text size, up to the largest and the smallest.
  await expect(log).toHaveClass(/size-medium/);
  await alice.keyboard.press("+");
  await expect(log).toHaveClass(/size-large/);
  await alice.keyboard.press("+");
  await expect(log).toHaveClass(/size-xlarge/);
  await alice.keyboard.press("+");
  await expect(log).toHaveClass(/size-xlarge/);
  await alice.keyboard.press("-");
  await expect(log).toHaveClass(/size-large/);
  await alice.keyboard.press("-");
  await alice.keyboard.press("-");
  await expect(log).toHaveClass(/size-small/);
  await alice.keyboard.press("-");
  await expect(log).toHaveClass(/size-small/);
  await alice.keyboard.press("=");
  await expect(log).toHaveClass(/size-medium/);

  // n goes back to the newest message from a log scrolled up.
  const jump = alice.locator(".chat-jump");
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(jump).toBeVisible();
  expect(await fromEnd()).toBeGreaterThan(100);
  await elsewhere();
  await alice.keyboard.press("n");
  await expect(jump).toHaveCount(0);
  await expect.poll(fromEnd).toBeLessThan(4);

  // e opens the picker, with the search focused, and the key then types in it.
  const picker = alice.getByRole("dialog", { name: "Emoji and emotes" });
  const search = picker.getByRole("searchbox", { name: "Search emoji and emotes" });
  await elsewhere();
  await alice.keyboard.press("e");
  await expect(picker).toBeVisible();
  await expect(search).toBeFocused();
  await alice.keyboard.press("e");
  await expect(search).toHaveValue("e");
  await alice.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  // s opens the settings menu, which lists the keys; typing in its fields leaves it open.
  const menu = alice.getByRole("dialog", { name: "Chat settings" });
  await elsewhere();
  await alice.keyboard.press("s");
  await expect(menu).toBeVisible();
  await openGroup(menu, "Keyboard shortcuts");
  await expect(menu.locator("kbd")).toHaveText(["c", "n", "+", "-", "e", "s"]);
  await expect(menu.getByRole("term")).toHaveCount(6);
  await expect(menu.getByRole("definition").first()).toHaveText("Write a message");
  await closeGroup(menu, "Keyboard shortcuts");
  await openGroup(menu, "Mentions");
  const words = menu.getByLabel("Highlight words");
  await words.press("s");
  await expect(words).toHaveValue("s");
  await expect(menu).toBeVisible();
  await closeGroup(menu, "Mentions");
  // The dialog has its own keys: c does not take the focus out of it.
  await openGroup(menu, "Appearance");
  await menu.getByLabel("Show timestamps").focus();
  await alice.keyboard.press("c");
  await expect(box).not.toBeFocused();
  // Escape gives the focus to the button, which is outside the dialog, so s shuts it again.
  await alice.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await alice.keyboard.press("s");
  await expect(menu).toBeVisible();
  await alice.keyboard.press("s");
  await expect(menu).toBeHidden();

  await alice.context().close();
  await bob.context().close();
});

test("hiding a user removes their messages and replies to them for this viewer, in every channel", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `hide_${run}.hang`;
  const [alice, bob, carol] = [`alice_${run}`, `bob_${run}`, `carol_${run}`];
  const viewer = await join(browser, broadcast, alice);
  const pageBob = await join(browser, broadcast, bob);
  const pageCarol = await join(browser, broadcast, carol);
  await type(viewer, "alice here");
  await type(pageBob, "bob speaking");
  await expect(pageCarol.getByRole("listitem")).toHaveCount(2);
  await pageCarol.getByRole("button", { name: `Reply to ${bob}` }).click();
  await type(pageCarol, "carol answers bob");
  await type(pageCarol, "carol on her own");
  const rows = viewer.getByRole("listitem");
  await expect(rows).toHaveCount(4);

  // The viewer's own card has nothing to hide.
  const card = viewer.getByRole("dialog");
  await viewer.getByRole("button", { name: alice }).first().click();
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await expect(card.getByRole("button", { name: /messages$/ })).toHaveCount(0);
  await card.getByRole("button", { name: "Close" }).click();

  await viewer.getByRole("button", { name: bob }).first().click();
  await expect(card.getByRole("listitem")).toHaveText([/bob speaking$/]);
  await card.getByRole("button", { name: "Hide messages" }).click();
  await expect(card.getByRole("button", { name: "Show messages" })).toBeVisible();
  // The card no longer lists what they said unless asked.
  await expect(card.getByRole("listitem")).toHaveCount(0);
  await card.getByRole("button", { name: "List them anyway" }).click();
  await expect(card.getByRole("listitem")).toHaveText([/bob speaking$/]);
  await card.getByRole("button", { name: "Close" }).click();
  // Completion no longer offers them.
  const box = viewer.getByLabel("Message", { exact: true });
  await box.fill(`@${carol.slice(0, 5)}`);
  await expect(viewer.getByRole("option")).toHaveText([`@${carol}`]);
  await box.fill(`@${bob.slice(0, 4)}`);
  await expect(viewer.getByRole("listbox", { name: "Suggestions" })).toBeHidden();
  await box.fill("");
  // Bob's message and carol's reply to it are gone, and so is what bob sends next.
  await expect(rows).toHaveText([/alice here$/, /carol on her own$/]);
  await type(pageBob, "bob again");
  await type(pageCarol, "carol once more");
  await expect(rows).toHaveText([/alice here$/, /carol on her own$/, /carol once more$/]);
  // Nobody else is affected.
  await expect(pageCarol.getByRole("listitem")).toHaveCount(6);

  // The choice is kept across reloads and other channels, and the menu undoes it.
  await viewer.reload();
  await expect(rows).toHaveText([/alice here$/, /carol on her own$/, /carol once more$/]);
  const elsewhere = `other_${run}.hang`;
  await viewer.goto(`${control.webUrl}/chat.html?broadcast=${elsewhere}`);
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${elsewhere} as ${alice}`);
  const settings = await openSettings(viewer);
  await openGroup(settings, "Hidden users");
  await viewer.getByRole("button", { name: `Show messages from ${bob} again` }).click();
  await expect(viewer.getByText("No one is hidden.")).toBeVisible();
  await viewer.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await expect(viewer.getByRole("listitem")).toHaveCount(6);
});

test("moderators delete, time out and ban from the chat column, and viewers have no controls", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `modinline_${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [alice, bob, mod, boss] = ["alice", "bob", "mod", "boss"].map((who) => `${who}_${run}`);
  const pageAlice = await join(browser, broadcast, alice);
  const pageBob = await join(browser, broadcast, bob);
  const pageMod = await join(browser, broadcast, mod, "moderator");
  await type(pageAlice, "hello");
  await type(pageBob, "unwanted");
  await expect(pageMod.getByRole("listitem")).toHaveCount(2);

  // Viewers see no controls, and the service refuses their calls.
  await expect(pageBob.getByRole("button", { name: /^Delete message/ })).toHaveCount(0);
  await pageBob.getByRole("button", { name: alice }).first().click();
  await expect(pageBob.getByRole("dialog").getByRole("listitem")).toHaveCount(1);
  await expect(
    pageBob.getByRole("dialog").getByRole("heading", { name: "Moderation" }),
  ).toHaveCount(0);
  await pageBob.keyboard.press("Escape");
  const id = await pageBob.getByRole("listitem").last().getAttribute("data-id");
  await expect(rpcAs(pageBob, "chat:delete", { channel, id })).rejects.toMatchObject({ code: 403 });
  await expect(
    rpcAs(pageBob, "chat:timeout", { channel, user_id: await accountId(pageAlice), seconds: 60 }),
  ).rejects.toMatchObject({ code: 403 });

  // Delete asks for nothing. Moderators see the text struck through, viewers a placeholder, and a
  // page opened later does not have it.
  await pageMod.getByRole("button", { name: `Delete message from ${bob}` }).click();
  const gone = pageMod.getByRole("listitem").last();
  await expect(gone).toHaveClass(/deleted/);
  await expect(gone).toContainText("unwanted (deleted)");
  for (const page of [pageAlice, pageBob]) {
    await expect(page.getByRole("listitem").last()).toContainText(`${bob}: message deleted`);
    await expect(page.getByRole("listitem").last()).not.toContainText("unwanted");
  }
  await expect(pageMod.getByRole("button", { name: `Delete message from ${bob}` })).toHaveCount(0);
  const late = await watch(browser, broadcast);
  await expect(late.getByRole("listitem")).toHaveText([/alice_\w+: hello$/]);

  // A time-out from a preset has no confirmation, and the viewer is stopped at once.
  await pageMod.getByRole("button", { name: alice }).first().click();
  const card = pageMod.getByRole("dialog");
  await expect(card.getByRole("heading", { name: "Moderation" })).toBeVisible();
  await card.getByRole("button", { name: "Time out for 10 minutes" }).click();
  await expect(card.getByRole("status")).toHaveText(`Timed out ${alice} for 10 minutes.`);
  await expect(card).toContainText("Timed out until");
  await expect(pageAlice.locator(".chat-blocked")).toHaveText(/^You are timed out for another/);
  // Her earlier message leaves the log: struck through for moderators, a placeholder for others.
  await expect(pageMod.locator("li.chat-row").first()).toContainText("hello (deleted)");
  await expect(pageBob.locator("li.chat-row").first()).toContainText(`${alice}: message deleted`);
  await card.getByRole("button", { name: "Lift time-out" }).click();
  await expect(card.getByRole("button", { name: "Lift time-out" })).toHaveCount(0);
  await expect(pageAlice.locator(".chat-blocked")).toHaveCount(0);

  // A custom length, whole and in range.
  await card.getByLabel("Custom length").fill("0");
  await expect(card.getByRole("button", { name: "Time out", exact: true })).toBeDisabled();
  await expect(card).toContainText("Choose a whole length");
  await card.getByLabel("Custom length").fill("90");
  await card.getByRole("button", { name: "Time out", exact: true }).click();
  await expect(card.getByRole("status")).toHaveText(`Timed out ${alice} for 90 minutes.`);
  await card.getByRole("button", { name: "Lift time-out" }).click();
  await expect(card.getByRole("button", { name: "Lift time-out" })).toHaveCount(0);

  // A ban asks first; cancelling bans no one.
  await card.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(card).toContainText(`Ban ${alice} from this channel?`);
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(pageAlice.getByLabel("Message", { exact: true })).toBeEnabled();
  await card.getByRole("button", { name: "Ban", exact: true }).click();
  await card.getByRole("button", { name: "Confirm ban" }).click();
  await expect(card).toContainText("Banned from this channel.");
  await expect(pageAlice.locator(".chat-blocked")).toHaveText("You are banned from this channel.");
  await expect(pageAlice.getByLabel("Message", { exact: true })).toBeDisabled();
  await card.getByRole("button", { name: "Unban" }).click();
  await expect(card.getByRole("button", { name: "Unban" })).toHaveCount(0);
  await expect(pageAlice.getByLabel("Message", { exact: true })).toBeEnabled();
  await pageMod.keyboard.press("Escape");

  // Moderators cannot act on themselves: their own card has no controls.
  await type(pageMod, "from the mod");
  await pageMod.getByRole("button", { name: mod }).first().click();
  await expect(card.getByRole("heading", { name: "Moderation" })).toHaveCount(0);
  await pageMod.keyboard.press("Escape");

  // Every action is in the admin's audit log.
  const pageBoss = await open(browser);
  await signUp(pageBoss, boss, "admin");
  await pageBoss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = pageBoss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${mod} unbanned ${alice} in`),
    new RegExp(`${mod} banned ${alice} in`),
    new RegExp(`${mod} unbanned ${alice} in`),
    new RegExp(`${mod} timed out ${alice} until`),
    new RegExp(`${mod} unbanned ${alice} in`),
    new RegExp(`${mod} timed out ${alice} until`),
    new RegExp(`${mod} deleted a message from ${bob} in`),
  ]);
});

test("viewers report a message or a chatter from the row and the card, and moderators read the reports", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `report_${run}.hang`;
  const [alice, bob, mod] = ["alice", "bob", "mod"].map((who) => `${who}_${run}`);
  const pageAlice = await join(browser, broadcast, alice);
  const pageBob = await join(browser, broadcast, bob);
  await type(pageAlice, "first rude words");
  await type(pageAlice, "second rude words");
  await expect(pageBob.getByRole("listitem")).toHaveCount(2);

  // Nobody reports themselves: no button on their own rows, none on their own card, and the
  // service refuses it.
  await expect(pageAlice.getByRole("button", { name: /^Report what / })).toHaveCount(0);
  await pageAlice.getByRole("button", { name: alice }).first().click();
  await expect(pageAlice.getByRole("dialog", { name: alice, exact: true })).toBeVisible();
  await expect(pageAlice.getByRole("button", { name: /^Report/ })).toHaveCount(0);
  await pageAlice.keyboard.press("Escape");
  const refused = await pageAlice.evaluate(
    async (id) => {
      const response = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target_type: "chat_user",
          target_id: `${location.search.split("broadcast=")[1]}/${id}`,
          reason: "spam",
        }),
      });
      return response.status;
    },
    await accountId(pageAlice),
  );
  expect(refused).toBe(400);

  // A guest is asked to sign in.
  const guest = await watch(browser, broadcast);
  await guest
    .getByRole("button", { name: `Report what ${alice} said` })
    .first()
    .click();
  await expect(
    guest.getByRole("dialog", { name: `Report what ${alice} said` }).getByRole("link", {
      name: "Sign in",
    }),
  ).toBeVisible();
  await guest.keyboard.press("Escape");
  await guest.getByRole("button", { name: alice }).first().click();
  await guest.getByRole("button", { name: "Report user" }).click();
  await expect(
    guest.getByRole("dialog", { name: `Report ${alice}` }).getByRole("link", { name: "Sign in" }),
  ).toBeVisible();

  // The first message, from its row, with the reason and a note.
  await pageBob
    .getByRole("button", { name: `Report what ${alice} said` })
    .first()
    .click();
  const form = pageBob.getByRole("dialog", { name: `Report what ${alice} said` });
  await expect(form).toContainText("first rude words");
  await expect(form.getByRole("button", { name: "Send report" })).toBeDisabled();
  await form.getByLabel("Reason").selectOption("harassment");
  await form.getByLabel("Note (optional)").fill("keeps going");
  await form.getByRole("button", { name: "Send report" }).click();
  await expect(form.getByRole("status")).toHaveText("Thanks for letting us know.");
  await form.getByRole("button", { name: "Close" }).click();
  await expect(form).toBeHidden();

  // The second message and the user, from the card, which stays open beneath the dialog.
  await pageBob.getByRole("button", { name: alice }).first().click();
  const card = pageBob.getByRole("dialog", { name: alice, exact: true });
  await card.getByRole("button", { name: /^Report .second rude words/ }).click();
  const second = pageBob.getByRole("dialog", { name: `Report what ${alice} said` });
  await expect(second).toContainText("second rude words");
  await second.getByLabel("Reason").selectOption("spam");
  await second.getByRole("button", { name: "Send report" }).click();
  await expect(second.getByRole("status")).toHaveText("Thanks for letting us know.");
  await second.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Report user" }).click();
  const user = pageBob.getByRole("dialog", { name: `Report ${alice}` });
  await user.getByLabel("Reason").selectOption("hate");
  await user.getByRole("button", { name: "Send report" }).click();
  await expect(user.getByRole("status")).toHaveText("Thanks for letting us know.");
  await user.getByRole("button", { name: "Close" }).click();
  await pageBob.keyboard.press("Escape");

  // Moderators read them with the channel's link, and the report keeps what was said.
  const pageMod = await open(browser);
  await signUp(pageMod, mod, "moderator");
  await pageMod.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const reports = pageMod
    .getByRole("list", { name: "Open reports" })
    .getByRole("listitem")
    .filter({ hasText: broadcast });
  await expect(reports).toHaveCount(3);
  await expect(reports.nth(0)).toContainText(
    `${bob} reported chatter ${alice} in ${broadcast}: Hateful content`,
  );
  await expect(reports.nth(1)).toContainText(
    `${bob} reported message from ${alice} in ${broadcast}`,
  );
  await expect(reports.nth(1)).toContainText("second rude words");
  await expect(reports.nth(2)).toContainText("first rude words");
  await expect(reports.nth(2)).toContainText("Harassment or bullying keeps going");
  await expect(reports.nth(2).getByRole("link", { name: "Open channel" })).toHaveAttribute(
    "href",
    `/watch/${broadcast.replace(/\.hang$/, "")}`,
  );
  const listed = (await (await pageMod.request.get(`${control.webUrl}/api/reports`)).json()) as {
    reports: { target_type: string; chat?: { text?: string; user: string; sent_at?: string } }[];
  };
  const kept = listed.reports.filter((report) => report.chat?.text === "first rude words");
  expect(kept).toHaveLength(1);
  expect(kept[0].chat?.user).toBe(alice);
  expect(Date.now() - Date.parse(kept[0].chat?.sent_at ?? "")).toBeLessThan(120_000);
});

// One grey pixel, as controld sends an image.
const pixel = "data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==";

/** Answers every link preview asked for on the page, and returns the links, as they come. */
async function fakePreviews(page: Page): Promise<string[]> {
  const links: string[] = [];
  await page.route("**/api/preview?*", (route) => {
    const link = new URL(route.request().url()).searchParams.get("url") ?? "";
    links.push(link);
    return route.fulfill({
      json: { site: "example.com", title: `About ${link}`, description: "Words", image: pixel },
    });
  });
  return links;
}

test("a link shows what it leads to, only once hovered and only to accounts", async ({
  browser,
}) => {
  const broadcast = `links_${unique()}.hang`;
  const alice = await join(browser, broadcast, `alice_${unique()}`);
  // Nothing answers for this one: controld refuses to look at its own machine.
  const local = control.healthUrl;
  await type(alice, local);
  const card = alice.getByRole("tooltip");
  await alice.getByRole("link", { name: local }).hover();
  await expect(card).toContainText("127.0.0.1");
  await expect(card).toContainText("This link has no preview.");

  const links = await fakePreviews(alice);
  const [one, two] = ["https://example.com/one", "https://example.com/two"];
  await type(alice, `${one} and ${two}`);
  await alice.getByRole("link", { name: one }).hover();
  await expect(card).toContainText(`About ${one}`);
  await expect(card.locator("img")).toHaveJSProperty("naturalWidth", 1);
  expect(links).toEqual([one]);
  // Off the link and onto its card, which stays, and off that, which closes it.
  await card.hover();
  await alice.waitForTimeout(400);
  await expect(card).toBeVisible();
  await alice.mouse.move(0, 0);
  await expect(card).toBeHidden();

  // From the keyboard, and Escape closes it.
  await alice.getByRole("link", { name: one }).focus();
  await alice.keyboard.press("Tab");
  await expect(card).toContainText(`About ${two}`);
  await alice.keyboard.press("Escape");
  await expect(card).toBeHidden();

  const guest = await watch(browser, broadcast);
  const asked = await fakePreviews(guest);
  await guest.getByRole("link", { name: one }).hover();
  await guest.waitForTimeout(600);
  await expect(guest.getByRole("tooltip")).toBeHidden();
  expect(asked).toEqual([]);
});

test("holding a finger on a link shows what it leads to, without opening it", async ({
  browser,
}) => {
  const broadcast = `press_${unique()}.hang`;
  const alice = await join(browser, broadcast, `alice_${unique()}`);
  await fakePreviews(alice);
  const href = "https://example.com/held";
  await type(alice, href);
  const card = alice.getByRole("tooltip");
  const box = await alice.getByRole("link", { name: href }).boundingBox();
  if (!box) throw new Error("the link is not shown");
  const finger = await alice.context().newCDPSession(alice);
  await finger.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const down = (x: number, y: number) =>
    finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  const up = () => finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  await down(box.x + 20, box.y + 5);
  await expect(card).toContainText(`About ${href}`);
  await up();
  await alice.waitForTimeout(400);
  await expect(card).toBeVisible();
  expect(alice.context().pages()).toHaveLength(1);

  await down(5, 5);
  await up();
  await expect(card).toBeHidden();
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

/** Counts the times the page starts its mention sound; the browser plays no sound in a test. */
async function countChimes(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const seen = { count: 0 };
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function (this: AudioContext) {
      seen.count++;
      return resume.call(this);
    };
    Object.assign(window, { chimes: seen });
  });
  return () =>
    page.evaluate(() => (window as unknown as { chimes: { count: number } }).chimes.count);
}

test("a hidden page counts mentions and replies in its title, and a list in the chat finds them", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `mentions_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`);
  const bob = await join(browser, broadcast, `bob_${run}`);
  const title = await alice.title();
  const log = alice.getByRole("listitem");
  const mentions = alice.getByRole("button", { name: /^Mentions/ });

  // Nothing counts while the page is shown, and a message that names nobody never does.
  await type(bob, `@alice_${run} seen at once`);
  await expect(log).toHaveCount(1);
  await expect(mentions).toHaveText("Mentions 1");
  expect(await alice.title()).toBe(title);

  await setHidden(alice, true);
  await type(bob, "no one in particular");
  await expect(log).toHaveCount(2);
  expect(await alice.title()).toBe(title);
  await type(bob, `hey @ALICE_${run}`);
  await expect.poll(() => alice.title()).toBe(`(1) ${title}`);

  // A reply counts like a mention, and the count climbs.
  await type(alice, "anyone there?");
  await bob.getByRole("button", { name: `Reply to alice_${run}` }).click();
  await type(bob, "yes");
  await expect.poll(() => alice.title()).toBe(`(2) ${title}`);

  // Showing the page clears it, and a later message adds nothing.
  await setHidden(alice, false);
  await expect.poll(() => alice.title()).toBe(title);
  await type(bob, `@alice_${run} again`);
  await expect(mentions).toHaveText("Mentions 4");
  expect(await alice.title()).toBe(title);

  // The list holds every mention and reply, newest first, with the log's own rows left alone.
  await expect(log).toHaveCount(6);
  await mentions.click();
  const listed = alice.getByRole("list", { name: "Mentions of you" }).getByRole("listitem");
  await expect(listed).toHaveText([
    new RegExp(`bob_${run}: @alice_${run} again$`),
    /: yes$/,
    new RegExp(`bob_${run}: hey @ALICE_${run}$`),
    /: @alice_\w+ seen at once$/,
  ]);

  // Enough messages push the first mention out of view; choosing it scrolls the log back. A
  // short window needs fewer. The pointer leaves the chat, as over the log it would hold the log
  // still. Alice and Bob take turns a second apart each, as chat refuses a sender's messages past
  // a few at once.
  await alice.setViewportSize({ width: 1280, height: 480 });
  await alice.mouse.move(0, 0);
  for (let i = 0; i < 12; i++) {
    await type(i % 2 ? alice : bob, `filler ${i}`);
    await expect(alice.locator("#log")).toContainText(`filler ${i}`);
    await alice.waitForTimeout(500);
  }
  const first = alice.locator("#log li", { hasText: "seen at once" });
  await expect(first).toHaveCount(0);
  await listed.last().getByRole("button").click();
  await expect(first).toBeInViewport();
  await expect(alice.getByRole("button", { name: /new messages?$|Back to the end/ })).toBeVisible();
});

test("the mention sound is off until asked for, and plays only for a hidden page", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `chime_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`);
  const bob = await join(browser, broadcast, `bob_${run}`);
  const chimes = await countChimes(alice);

  // Off by default: a hidden page counts the mention and stays quiet.
  const menu = await openSettings(alice);
  await openGroup(menu, "Mentions");
  const sound = menu.getByLabel("Sound for mentions while this tab is hidden");
  await expect(sound).not.toBeChecked();
  await alice.keyboard.press("Escape");
  const title = await alice.title();
  await setHidden(alice, true);
  await type(bob, `@alice_${run} quiet`);
  await expect.poll(() => alice.title()).toBe(`(1) ${title}`);
  expect(await chimes()).toBe(0);
  await setHidden(alice, false);

  // Turning it on plays the sound once, so the viewer hears what to expect.
  await openSettings(alice);
  await openGroup(menu, "Mentions");
  await sound.check();
  await expect.poll(chimes).toBe(1);
  await alice.keyboard.press("Escape");
  // Shown: no sound. Hidden: one.
  await type(bob, `@alice_${run} in view`);
  await expect(alice.locator("#log")).toContainText("in view");
  expect(await chimes()).toBe(1);
  await setHidden(alice, true);
  await type(bob, `@alice_${run} out of view`);
  await expect.poll(chimes).toBe(2);
  await expect.poll(() => alice.title()).toBe(`(1) ${title}`);

  // The choice is saved with the other settings, for the pop-out and the watch page alike.
  await alice.reload();
  await openSettings(alice);
  await expect(menu.getByRole("button", { name: /^Mentions Sound on/ })).toBeVisible();
  await openGroup(menu, "Mentions");
  await expect(sound).toBeChecked();
});

test("a channel's chat rules ask a viewer once per version, and the settings menu shows them again", async ({
  browser,
}) => {
  const run = unique();
  const streamerName = `rules_${run}`;
  const channel = streamerName.toLowerCase();
  const broadcast = `${channel}.hang`;
  const streamer = await open(browser);
  await signUpStreamer(streamer, streamerName);
  const setRules = async (rules: string) => {
    const saved = await streamer.request.put(`${control.webUrl}/api/channels/${channel}/info`, {
      data: { rules },
    });
    expect(saved.status()).toBe(200);
  };
  await setRules("Be kind.\nNo spoilers.");

  const viewer = await join(browser, broadcast, `viewer_${run}`);
  const box = viewer.getByLabel("Message", { exact: true });
  const card = viewer.getByRole("dialog", { name: "Chat rules" });
  await expect(box).toHaveAttribute("placeholder", "Send a message");
  await expect(card).toHaveCount(0);

  // The first focus shows the rules; the card may need a moment to read them.
  await expect(async () => {
    await box.blur();
    await box.focus();
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(card).toContainText("Be kind.");
  await expect(card).toContainText("No spoilers.");
  await card.getByRole("button", { name: "Got it" }).click();
  await expect(card).toHaveCount(0);
  await expect(box).toBeFocused();

  // Agreeing is remembered: the box takes focus again, and a reload, without the card.
  await box.blur();
  await box.focus();
  await type(viewer, "agreed");
  await expect(viewer.getByRole("listitem")).toHaveCount(1);
  await viewer.reload();
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${broadcast} as viewer_${run}`);
  await viewer.getByRole("button", { name: "Chat settings" }).click();
  await expect(viewer.getByRole("button", { name: "Chat rules" })).toBeVisible();
  await viewer.keyboard.press("Escape");
  await box.focus();
  await expect(card).toHaveCount(0);

  // The settings menu shows them again, and closing it gives the focus back to the menu's button.
  await viewer.getByRole("button", { name: "Chat settings" }).click();
  await viewer.getByRole("button", { name: "Chat rules" }).click();
  await expect(card).toBeVisible();
  await expect(card).toContainText("No spoilers.");
  await card.getByRole("button", { name: "Got it" }).click();
  await expect(card).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Chat settings" })).toBeFocused();

  // Edited rules ask again. Escape closes the card without agreeing, and does not bring it
  // straight back when the box gets its focus back.
  await setRules("Be kind. No spoilers. No links.");
  await viewer.reload();
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${broadcast} as viewer_${run}`);
  await expect(async () => {
    await box.blur();
    await box.focus();
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(card).toContainText("No links.");
  await viewer.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(card).toHaveCount(0);
  // The next page asks again, as nothing was agreed.
  await viewer.reload();
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${broadcast} as viewer_${run}`);
  await expect(async () => {
    await box.blur();
    await box.focus();
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass();
  await card.getByRole("button", { name: "Got it" }).click();

  // A channel with no rules behaves as before: no card, no menu row. So does one whose rules
  // were taken away.
  await setRules("");
  await viewer.reload();
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${broadcast} as viewer_${run}`);
  await viewer.getByRole("button", { name: "Chat settings" }).click();
  await expect(viewer.getByRole("button", { name: /^Hidden users/ })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Chat rules" })).toHaveCount(0);
  await viewer.keyboard.press("Escape");
  await box.focus();
  await expect(card).toHaveCount(0);
  const other = await join(browser, `norules_${run}.hang`, `plain_${run}`);
  await other.getByLabel("Message", { exact: true }).focus();
  await expect(other.getByRole("dialog")).toHaveCount(0);
});

test("the settings menu opens groups with a back arrow, shows each value and moves the focus", async ({
  browser,
}) => {
  const run = unique();
  const alice = await join(browser, `groups_${run}.hang`, `alice_${run}`);
  const menu = await openSettings(alice);

  // The list says where each setting stands, and a viewer has no channel modes.
  await expect(
    menu.getByRole("button", { name: /^Appearance Medium, (12|24)-hour$/ }),
  ).toBeVisible();
  await expect(menu.getByRole("button", { name: "Pause chat On hover" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Mentions Sound off, no words" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Hidden users No one" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(menu.getByRole("button", { name: /^Channel modes/ })).toHaveCount(0);
  await expect(menu.getByLabel("Text size")).toHaveCount(0);

  // A group replaces the list, and takes the focus.
  await openGroup(menu, "Appearance");
  await expect(menu.getByRole("button", { name: /^Pause chat/ })).toHaveCount(0);
  await menu.getByLabel("Text size").selectOption("xlarge");
  await menu.getByLabel("Time format").selectOption("24");
  await closeGroup(menu, "Appearance");
  await expect(menu.getByRole("button", { name: "Appearance Extra large, 24-hour" })).toBeVisible();

  // The same from the keyboard, and Back returns to the row it came from.
  await menu.getByRole("button", { name: /^Pause chat/ }).focus();
  await alice.keyboard.press("Enter");
  await expect(menu.getByRole("heading", { name: "Pause chat" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Back to chat settings" })).toBeFocused();
  await alice.keyboard.press("Enter");
  await expect(menu.getByRole("button", { name: /^Pause chat/ })).toBeFocused();
  await openGroup(menu, "Mentions");
  await menu.getByLabel("Highlight words").fill("zaal, stream");
  await closeGroup(menu, "Mentions");
  await expect(menu.getByRole("button", { name: "Mentions Sound off, 2 words" })).toBeVisible();

  // Escape closes the whole menu from inside a group, and the next opening starts at the list.
  await openGroup(menu, "Hidden users");
  await alice.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(alice.getByRole("button", { name: "Chat settings" })).toBeFocused();
  await openSettings(alice);
  await expect(menu.getByRole("button", { name: /^Hidden users/ })).toBeVisible();
  await alice.context().close();
});

test("the preview line shows the appearance settings as they are chosen", async ({ browser }) => {
  const run = unique();
  const alice = await join(browser, `preview_${run}.hang`, `alice_${run}`);
  const menu = await openSettings(alice);
  await openGroup(menu, "Appearance");
  const preview = menu.getByRole("figure", { name: "Preview" });

  // A time, a badge, a name, an emote and text, in the look the log has now.
  await expect(preview.locator(".chat-time")).toHaveText(/^6:53:20\s?PM$/);
  await expect(preview.getByRole("img", { name: "Moderator" })).toBeVisible();
  await expect(preview.locator(".chat-user")).toHaveText("Sam");
  await expect(preview.getByRole("img", { name: "Sparkle" })).toBeVisible();
  await expect(preview).toContainText("Hi there!");
  await expect(preview).toHaveCSS("font-size", "15px");

  await menu.getByLabel("Text size").selectOption("small");
  await expect(preview).toHaveCSS("font-size", "13px");
  await menu.getByLabel("Text size").selectOption("xlarge");
  await expect(preview).toHaveCSS("font-size", "22px");
  await menu.getByLabel("Time format").selectOption("24");
  await expect(preview.locator(".chat-time")).toHaveText("18:53:20");
  await menu.getByLabel("Show badges").uncheck();
  await expect(preview.getByRole("img", { name: "Moderator" })).toHaveCount(0);
  await menu.getByLabel("Name colours").uncheck();
  const ink = await preview.evaluate((element) => getComputedStyle(element).color);
  await expect(preview.locator(".chat-user")).toHaveCSS("color", ink);
  await menu.getByLabel("Show timestamps").uncheck();
  await expect(preview.locator(".chat-time")).toBeHidden();
  // Its emote moves, and stands on its first frame when animations are off.
  await expect(preview.locator("img.chat-emote")).toBeVisible();
  await menu.getByLabel("Animate emotes").uncheck();
  await expect(preview.locator("canvas.chat-emote")).toBeVisible();
  await expect(preview.locator("img.chat-emote")).toHaveCount(0);
  await alice.context().close();
});

test("each display setting shows in the log, and in the pop-out after a reload", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `alice_${run}.hang`;
  const alice = await join(browser, broadcast, `alice_${run}`, "streamer");
  const added = await alice.request.post(`${control.webUrl}/api/channels/alice_${run}/emotes`, {
    data: { code: "Blink", image: blinking },
  });
  expect(added.status()).toBe(201);
  await alice.reload();
  await expect(alice.getByRole("status")).toHaveText(`joined chat:${broadcast} as alice_${run}`);
  const links = await fakePreviews(alice);
  const [one, two] = ["https://example.com/one", "https://example.com/two"];
  await type(alice, `Blink ${one} ${two}`);
  const log = alice.locator("#log");
  const row = log.getByRole("listitem");
  await expect(row).toHaveCount(1);
  const time = row.locator(".chat-time");
  const emote = row.locator(".chat-emote");

  // The defaults: four sizes to come, the browser's own hour cycle, badges, an animated emote.
  await expect(log).toHaveClass(/size-medium/);
  await expect(time).toHaveText(/^\d{1,2}:\d{2}:\d{2}\s?[AP]M$/);
  await expect(row.getByRole("img", { name: "Streamer" })).toBeVisible();
  await expect(emote).toHaveJSProperty("tagName", "IMG");

  // Previews are on: a link asks once.
  const card = alice.getByRole("tooltip");
  await alice.getByRole("link", { name: one }).hover();
  await expect(card).toContainText(`About ${one}`);
  await alice.mouse.move(0, 0);
  await expect(card).toBeHidden();
  expect(links).toEqual([one]);

  const menu = await openSettings(alice);
  await openGroup(menu, "Appearance");
  await menu.getByLabel("Text size").selectOption("xlarge");
  await menu.getByLabel("Time format").selectOption("24");
  await menu.getByLabel("Show badges").uncheck();
  await menu.getByLabel("Link previews").uncheck();
  await expect(log).toHaveClass(/size-xlarge/);
  await expect(log).toHaveClass(/no-badges/);
  await expect(log).toHaveCSS("font-size", "22px");
  await expect(time).toHaveText(/^\d{1,2}:\d{2}:\d{2}$/);
  await expect(row.getByRole("img", { name: "Streamer" })).toHaveCount(0);
  await alice.keyboard.press("Escape");

  // Previews off: resting on a link opens nothing and asks the service for nothing.
  await alice.getByRole("link", { name: two }).hover();
  await alice.waitForTimeout(700);
  await expect(card).toBeHidden();
  await alice.getByRole("link", { name: two }).focus();
  await alice.keyboard.press("Shift+Tab");
  await alice.keyboard.press("Tab");
  await alice.waitForTimeout(700);
  await expect(card).toBeHidden();
  expect(links).toEqual([one]);

  // Emotes follow the browser's wish for less motion until the viewer says otherwise.
  await alice.emulateMedia({ reducedMotion: "reduce" });
  await expect(emote).toHaveJSProperty("tagName", "CANVAS");
  await openSettings(alice);
  await openGroup(menu, "Appearance");
  const animate = menu.getByLabel("Animate emotes");
  await expect(animate).not.toBeChecked();
  await animate.check();
  await alice.keyboard.press("Escape");
  await expect(emote).toHaveJSProperty("tagName", "IMG");
  await alice.emulateMedia({ reducedMotion: "no-preference" });
  await openSettings(alice);
  await openGroup(menu, "Appearance");
  await animate.uncheck();
  await alice.keyboard.press("Escape");
  await expect(emote).toHaveJSProperty("tagName", "CANVAS");
  // Its first frame, red, as in the log's other still emotes.
  await expect
    .poll(() =>
      emote.evaluate((canvas: HTMLCanvasElement) => [
        ...(canvas.getContext("2d")?.getImageData(0, 0, 1, 1).data ?? []),
      ]),
    )
    .toEqual([255, 0, 0, 255]);

  // The choices are saved for every page: the pop-out in a new tab shows them at once.
  const popout = await alice.context().newPage();
  await popout.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await expect(popout.locator("#log")).toHaveClass(/size-xlarge/);
  await expect(popout.locator("#log .chat-time").first()).toHaveText(/^\d{1,2}:\d{2}:\d{2}$/);
  await expect(popout.locator("#log").getByRole("img", { name: "Streamer" })).toHaveCount(0);
  await expect(popout.locator("#log canvas.chat-emote")).toBeVisible();
  await alice.context().close();
});

test("channel commands reply as the badged zaal bot", async ({ browser }) => {
  const run = unique();
  const name = `cmd_${run}`;
  const owner = await open(browser);
  await signUpStreamer(owner, name);
  await openSection(owner, "Chat");
  await owner.getByLabel("Command replies").fill("hello Hi $(user), $(1)!");
  await owner.getByRole("button", { name: "Save chat commands" }).click();
  await expect(owner.getByText("Chat commands saved.")).toBeVisible();
  const viewer = await join(browser, `${name.toLowerCase()}.hang`, `fan_${run}`);
  const input = viewer.getByLabel("Message", { exact: true });
  await input.fill("!hello welcome");
  await input.press("Enter");
  const line = viewer.locator("#log > *").filter({ hasText: `Hi fan_${run}, welcome!` });
  await expect(line).toContainText("zaal");
  await expect(line.getByLabel("Bot", { exact: true })).toBeVisible();
  await viewer.context().close();
  await owner.context().close();
});

test("chat waits for the owner's room permissions before accepting commands", async ({ page }) => {
  const owner = `host_${unique()}`;
  await signUp(page, owner, "streamer");
  const history = Promise.withResolvers<() => void>();
  await page.routeWebSocket(chat.gatewayUrl, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (String(frame).includes('"chat:history"')) {
        history.resolve(() => server.send(frame));
      } else {
        server.send(frame);
      }
    });
  });
  await page.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  const release = await history.promise;
  const box = page.getByLabel("Message", { exact: true });
  await expect(box).toBeDisabled();
  release();
  await expect(box).toBeEnabled();
  await box.fill("/help");
  await box.press("Enter");
  await expect(page.getByRole("listitem").filter({ hasText: "/predict" })).toBeVisible();
});

test("viewers of a lost gateway on another server are back in chat within 10 seconds", async ({
  browser,
}) => {
  const run = unique();
  const channel = `lost_${run}.hang`;
  const elsewhere = "wss://chat-1.example/connection/websocket";
  const lost: (() => Promise<void>)[] = [];
  let up = true;
  /** Has controld send the page elsewhere: to the test's own gateway, by another address. */
  const roam = async (page: Page, signedIn: boolean) => {
    await page.route("**/api/chat/gateways?*", async (route) => {
      const { token } = signedIn
        ? await (await page.request.get(`${control.webUrl}/api/chat/token`)).json()
        : {};
      await route.fulfill({ json: { gateways: [elsewhere], token } });
    });
    await page.routeWebSocket(elsewhere, (socket) => {
      if (!up) return void socket.close({ code: 1011 });
      const gateway = new WebSocket(chat.gatewayUrl);
      const waiting: string[] = [];
      gateway.addEventListener("open", () => {
        for (const frame of waiting.splice(0)) gateway.send(String(frame));
      });
      gateway.addEventListener("message", ({ data }) => socket.send(data));
      socket.onMessage((frame) => {
        if (gateway.readyState === WebSocket.OPEN) gateway.send(String(frame));
        else waiting.push(String(frame));
      });
      lost.push(async () => {
        gateway.close();
        await socket.close({ code: 1011 });
      });
    });
  };

  const viewer = await open(browser);
  await signUp(viewer, `fan_${run}`);
  await roam(viewer, true);
  await viewer.goto(`${control.webUrl}/chat.html?broadcast=${channel}`);
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${channel} as fan_${run}`);
  const guest = await open(browser);
  await roam(guest, false);
  await guest.goto(`/chat.html?broadcast=${channel}`);
  await expect(guest.getByRole("status")).toHaveText(`reading chat:${channel}; sign in to send`);
  const home = await join(browser, channel, `home_${run}`);
  expect(lost).toHaveLength(2);
  await type(viewer, "from elsewhere");
  for (const page of [guest, home]) {
    await expect(page.locator("#log")).toContainText("from elsewhere");
  }

  up = false;
  const began = Date.now();
  await Promise.all(lost.map((close) => close()));
  await type(home, "while you were away");
  for (const page of [viewer, guest]) {
    await expect(page.locator("#log")).toContainText("while you were away", { timeout: 10_000 });
  }
  expect(Date.now() - began).toBeLessThan(10_000);
  await expect(viewer.getByRole("status")).toHaveText(`joined chat:${channel} as fan_${run}`);
  await type(viewer, "back at home");
  await expect(home.locator("#log")).toContainText("back at home");
  for (const page of [viewer, guest, home]) await page.context().close();
});
