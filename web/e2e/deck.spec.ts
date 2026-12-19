import { expect, test } from "@playwright/test";
import { Centrifuge } from "centrifuge";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { chat, control } from "./stack.ts";

test("chat links reach triage and keyboard decisions update another reviewer", async ({
  browser,
  page,
}) => {
  const run = unique();
  const owner = `host_${run}`,
    helper = `help_${run}`,
    viewer = `fan_${run}`;
  const review = await browser.newPage();
  const sender = await browser.newPage();
  const base = control.webUrl;
  const broadcast = `${owner}.hang`;
  const path = `${base}/api/channels/${owner}/triage`;
  const deck = `${base}/api/me/deck`;
  const grant = `${deck}/helpers/${helper}`;
  await signUp(page, owner, "streamer");
  await signUp(review, helper);
  await signUp(sender, viewer);
  expect(
    (await page.request.put(deck, { data: { enabled: true, command: "!submit" } })).status(),
  ).toBe(204);
  expect((await page.request.put(grant, { data: { can_curate: true } })).status()).toBe(204);
  expect((await review.request.get(path)).status()).toBe(403);
  expect((await page.request.put(grant, { data: { can_triage: true } })).status()).toBe(204);
  expect((await review.request.get(`${base}/api/channels/${owner}/watch`)).status()).toBe(403);
  expect((await review.request.post(`${base}/api/channel/events/token`)).status()).toBe(403);

  await page.goto(`${base}/moderate`);
  await page.getByRole("link", { name: "Triage" }).press("Enter");
  await review.goto(`${base}/moderate?broadcast=${broadcast}`);
  await expect(review.getByText("Live updates on")).toBeVisible();
  await expect(page.getByText("Live updates on")).toBeVisible();
  await expect(review.getByRole("navigation", { name: "Moderation" }).getByRole("link")).toHaveText(
    ["Triage"],
  );
  await expect(review.locator("#channel")).toHaveCount(0);
  await sender.goto(`${base}/chat.html?broadcast=${broadcast}`);
  await expect(sender.getByRole("status")).toHaveText(`joined chat:${broadcast} as ${viewer}`);

  const desk = await page.context().newPage();
  await desk.goto(`${base}/desk#deck`);
  const panel = desk.getByRole("region", { name: "Link deck" });
  await expect(panel.getByText("Live updates on")).toBeVisible();
  await expect(panel.getByText("No approved links yet.")).toBeVisible();

  // Observe the same owner feed the producer desk uses.
  const { token, channel } = await (
    await page.request.post(`${base}/api/channel/events/token`)
  ).json();
  const client = new Centrifuge(chat.gatewayUrl, { token });
  const changes: object[] = [];
  const plays: object[] = [];
  client.on("publication", (event) => {
    if (event.channel === channel && event.data.type === "deck.now_playing") plays.push(event.data);
    if (event.channel === channel && event.data.type === "deck.changed") changes.push(event.data);
  });
  client.connect();
  try {
    await client.ready(5000);
    const send = async (slug: string) => {
      const input = sender.getByLabel("Message", { exact: true });
      await input.fill(`!submit https://example.invalid/${slug} private comment`);
      await input.press("Enter");
    };
    const items = review.getByRole("list", { name: "Pending links" }).getByRole("listitem");
    const other = page.getByRole("list", { name: "Pending links" }).getByRole("listitem");
    await send("first");
    await expect(items).toHaveCount(1);
    await expect(other).toHaveCount(1);
    await items.first().getByLabel("Notes").fill("draft");
    await send("second");
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText("/second");
    await expect(items.last().getByLabel("Notes")).toHaveValue("draft");
    await expect(other).toHaveCount(2);
    await expect(review.getByText("private comment")).toHaveCount(0);
    await expect.poll(() => changes.length, { timeout: 10000 }).toBe(4);
    const first = items.first();
    await first.getByRole("link").focus();
    await review.keyboard.press("Tab");
    await expect(first.getByLabel("Notes")).toBeFocused();
    await review.keyboard.type("arrange a read");
    await review.keyboard.press("Tab");
    await review.keyboard.type("flashes");
    await review.keyboard.press("Tab");
    await review.keyboard.type("Opening");
    await review.keyboard.press("Tab");
    const approve = first.getByRole("button", { name: "Approve" });
    await expect(approve).toBeFocused();
    const start = Date.now();
    await review.keyboard.press("a");
    const second = panel.getByRole("button", { name: /\/second/ });
    await expect(second).toBeVisible({ timeout: 1000 });
    const elapsed = Date.now() - start;
    test.info().annotations.push({ type: "approval to desk", description: `${elapsed} ms` });
    expect(elapsed).toBeLessThan(1000);
    await expect(other).toHaveCount(1);
    await expect(other.first()).toContainText("/first");
    await expect(approve).toBeFocused();
    await review.keyboard.press("r");
    await expect(other).toHaveCount(0);
    await expect(review.getByRole("button", { name: "Refresh queue" })).toBeFocused();
    await expect.poll(() => changes.length).toBe(6);
    for (const event of changes) expect(Object.keys(event).sort()).toEqual(["at", "id", "type"]);

    await send("third");
    await expect(items).toHaveCount(1);
    const {
      items: [{ id }],
    } = await (await review.request.get(path)).json();
    expect((await page.request.delete(grant)).status()).toBe(204);
    expect((await review.request.get(path)).status()).toBe(403);
    expect((await review.request.post(`${path}/token`)).status()).toBe(403);
    expect(
      (await review.request.put(`${path}/${id}`, { data: { action: "approve" } })).status(),
    ).toBe(403);
    await review.getByRole("button", { name: "Refresh queue" }).press("Enter");
    await expect(items).toHaveCount(0);
    await expect(review.getByText("Triage access ended.")).toBeVisible();
    await expect(other).toHaveCount(1);

    // A curator can drag between segments but cannot control playback.
    expect((await page.request.put(grant, { data: { can_curate: true } })).status()).toBe(204);
    await review.goto(`${base}/desk?channel=${owner}`);
    const shared = review.getByRole("region", { name: "Link deck" });
    await expect(shared.getByText("Live updates on")).toBeVisible();
    await expect(shared.getByRole("button", { name: "Set now playing" })).toHaveCount(0);
    expect(
      (
        await page.request.put(`${path}/${id}`, { data: { action: "approve", segment: "Closing" } })
      ).status(),
    ).toBe(204);
    await expect(shared.getByRole("heading", { name: "Closing" })).toBeVisible();
    await shared
      .getByRole("button", { name: /\/third/ })
      .dragTo(shared.getByRole("button", { name: /\/second/ }));
    const rows = panel.getByRole("listitem");
    await expect(rows.first()).toContainText("/third");
    await expect(panel.getByRole("heading", { name: "Opening" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Closing" })).toHaveCount(0);

    await desk.setViewportSize({ width: 390, height: 844 });
    await second.click();
    await expect(panel.getByText("arrange a read")).toBeVisible();
    await expect(panel.getByText(/flashes/)).toBeVisible();
    await panel.getByRole("button", { name: /\/third/ }).click();
    await expect(panel.getByRole("link")).toHaveCount(1);
    await expect(panel.getByRole("link")).toContainText("/third");
    await expect(second).toHaveAttribute("aria-expanded", "false");
    expect(
      await panel.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 390,
      ),
    ).toBe(true);
    await rows.last().getByRole("button", { name: "Move up" }).click();
    await expect(shared.getByRole("listitem").first()).toContainText("/second");
    // The owner and helper refresh independently. Wait for the desk we click.
    await expect(rows.first()).toContainText("/second");
    await rows.first().getByRole("button", { name: "Set now playing" }).click();
    await expect(shared.getByRole("status")).toContainText("/second");
    await expect.poll(() => plays.length).toBe(1);
    expect(Object.keys(plays[0] ?? {}).sort()).toEqual(["at", "id", "type"]);
    await panel.getByRole("button", { name: "Finish" }).click();
    await expect(shared.getByRole("listitem")).toHaveCount(1);
    await expect(shared.getByRole("status")).toHaveCount(0);
  } finally {
    await desk.close();
    client.disconnect();
    await review.close();
    await sender.close();
  }
});

test("the paired deck overlay follows play and finish in under a second", async ({
  page: desk,
  browser,
}) => {
  const base = control.webUrl;
  const owner = `host_${unique()}`;
  await signUp(desk, owner, "streamer");
  expect(
    (
      await desk.request.put(`${base}/api/me/deck`, { data: { enabled: true, command: "!submit" } })
    ).status(),
  ).toBe(204);
  await desk.goto(`${base}/chat.html?broadcast=${owner}.hang`);
  await expect(desk.getByRole("status")).toHaveText(`joined chat:${owner}.hang as ${owner}`);
  const input = desk.getByLabel("Message", { exact: true });
  await input.fill("!submit https://example.invalid/private private comment");
  await input.press("Enter");
  const triage = `${base}/api/channels/${owner}/triage`;
  const pending = async () => (await (await desk.request.get(triage)).json()).items;
  await expect.poll(pending).toHaveLength(1);
  const [{ id }] = await pending();
  expect(
    (
      await desk.request.put(`${triage}/${id}`, {
        data: { action: "approve", notes: "private notes", trigger_warning: "flashes" },
      })
    ).status(),
  ).toBe(204);
  await desk.goto(`${base}/desk#deck`);
  const panel = desk.getByRole("region", { name: "Link deck" });
  await openSection(desk, "Overlays and goals");
  const popup = desk.waitForEvent("popup");
  await desk.getByRole("link", { name: "Pair deck browser source" }).click();
  await openSection(desk, "Link deck");
  const setup = await popup;
  const code = (await setup.locator("#overlay p").textContent())?.trim().split(" ").at(-1) ?? "";
  await setup.close();
  const obs = await browser.newPage();
  const source = `${base}/deck-overlay.html`;
  const snapshot = `${base}/api/channel/deck/source`;
  expect((await desk.request.get(snapshot)).status()).toBe(401);
  await obs.goto(source);
  await obs.getByLabel("Pairing code").fill(code);
  const initial = obs.waitForResponse(snapshot);
  await obs.getByRole("button", { name: "Pair" }).click();
  expect(await (await initial).json()).toBeNull();
  await expect(obs).toHaveURL(source);
  const replay = await obs.request.post(`${base}/api/channel/events/source`, {
    headers: { Authorization: `Bearer ${code}` },
  });
  expect(replay.status()).toBe(401);
  const overlay = obs.locator("#overlay");
  const play = panel.getByRole("button", { name: "Set now playing" });
  await play.click({ trial: true });
  const playing = Date.now();
  await play.click();
  await expect(overlay.getByText("Trigger warning · flashes")).toBeVisible({ timeout: 1000 });
  const delay = Date.now() - playing;
  test.info().annotations.push({ type: "play to overlay", description: `${delay} ms` });
  expect(delay).toBeLessThan(1000);
  await expect(overlay).toHaveText("Trigger warning · flashesNow playing · Title unavailable");
  const finish = panel.getByRole("button", { name: "Finish" });
  await finish.click({ trial: true });
  const finishing = Date.now();
  await finish.click();
  await expect(overlay).toBeEmpty({ timeout: 1000 });
  const clearDelay = Date.now() - finishing;
  test.info().annotations.push({ type: "finish to clear", description: `${clearDelay} ms` });
  expect(clearDelay).toBeLessThan(1000);
  await obs.close();
});

test("the deck source refetches on reconnect and displays titles as text", async ({ page }) => {
  const channel = "events:owner";
  let connections = 0;
  let disconnect: (() => Promise<void>) | undefined;
  await page.route("**/api/channel/events/source", (route) =>
    route.fulfill({ json: { token: "scoped", channel, credential: "renewable" } }),
  );
  await page.route("**/api/channel/deck/source?next=1", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer renewable");
    expect(route.request().headers().cookie).toBeUndefined();
    return route.fulfill({
      json:
        connections < 2
          ? {
              title: "First",
              trigger_warning: "flashes",
              up_next: "<b>Second</b>",
              question: "Why?",
            }
          : { title: "<b>Second</b>" },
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
  await page.goto("/deck-overlay.html?next=1");
  await page.getByLabel("Pairing code").fill("once");
  await page.getByRole("button", { name: "Pair" }).click();
  const overlay = page.locator("#overlay");
  await expect(overlay.getByText("Question · Why?")).toBeVisible();
  await expect(overlay.getByText("Now playing · First")).toBeVisible();
  await expect(overlay.getByText("Up next · <b>Second</b>")).toBeVisible();
  await expect.poll(() => connections).toBe(1);
  await disconnect?.();
  await expect(overlay).toHaveText("Now playing · <b>Second</b>", { timeout: 4000 });
});

test("admins grant access separately from the channel owner's AI opt-in", async ({
  browser,
  page,
}) => {
  const owner = `host_${unique()}`;
  const admin = await browser.newPage();
  await signUp(page, owner, "streamer");
  await signUp(admin, `boss_${unique()}`, "admin");
  await page.reload();
  await openSection(page, "Link deck");
  const off = page.getByText("AI summaries are off.", { exact: false });
  await expect(off).toBeVisible();
  await admin.goto(`${control.webUrl}/moderate?broadcast=${owner}.hang`);
  const allow = admin.getByRole("button", { name: "Allow AI summaries" });
  const revoke = admin.getByRole("button", { name: "Revoke AI access" });
  await allow.click();
  await expect(revoke).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Turn on AI summaries" }).click();
  await expect(page.getByRole("button", { name: "Turn off AI summaries" })).toBeVisible();
  await revoke.click();
  await expect(allow).toBeVisible();
  await page.reload();
  await expect(off).toBeVisible();
  await admin.close();
});
