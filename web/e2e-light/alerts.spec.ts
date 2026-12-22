// Alert settings: the desk's form, and the paired alerts source that reads them.
import { expect, test } from "./api.ts";

const setting = {
  enabled: true,
  seconds: 6,
  message: "",
  image: "",
  sound: "",
  volume: 100,
  randomize: false,
  variants: [],
};
const alerts = {
  follow: setting,
  raid: setting,
  redemption: setting,
  clip: setting,
  poll: { ...setting, enabled: false },
  goal: { ...setting, enabled: false },
};

test("a streamer changes an alert on the desk", async ({ page }) => {
  let sent: unknown;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path !== "/api/channel/alerts") return route.fulfill({ status: 404 });
    if (route.request().method() === "PUT") sent = route.request().postDataJSON();
    return route.fulfill({ json: sent ?? { alerts } });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const panel = page.getByRole("region", { name: "Alert settings" });
  const follow = panel.getByRole("group", { name: "New follower" });
  await follow.getByLabel("Seconds on screen").fill("12");
  await follow.getByLabel("Message").fill("Welcome, {name}");
  await panel.getByRole("group", { name: "Poll result" }).getByLabel("Show").check();
  await panel.getByRole("button", { name: "Save alert settings" }).click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  expect(sent).toEqual({
    alerts: {
      ...alerts,
      follow: { ...setting, seconds: 12, message: "Welcome, {name}" },
      poll: { ...setting, enabled: true },
    },
  });
});

// A 1x1 transparent PNG.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("a streamer gives an alert an image and a sound", async ({ page }) => {
  let sent: unknown;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path === "/api/channel/alerts/image")
      return route.fulfill({ json: { file: "a.png", url: "/api/alert-media/alice/a.png" } });
    if (path === "/api/channel/alerts/sound")
      return route.fulfill({ status: 400, json: { error: "sound: at most 15 seconds" } });
    if (path === "/api/alert-media/alice/a.png")
      return route.fulfill({ contentType: "image/png", body: png });
    if (path !== "/api/channel/alerts") return route.fulfill({ status: 404 });
    if (route.request().method() === "PUT") sent = route.request().postDataJSON();
    return route.fulfill({ json: sent ?? { alerts } });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const panel = page.getByRole("region", { name: "Alert settings" });
  const follow = panel.getByRole("group", { name: "New follower" });
  await follow
    .getByLabel("New follower image file")
    .setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
  await expect(follow.getByRole("img", { name: "New follower alert" })).toBeVisible();
  // The button stands in for the picker.
  await expect(follow.getByLabel("New follower image file")).toBeHidden();
  await follow
    .getByLabel("New follower sound file")
    .setInputFiles({ name: "a.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("long") });
  await expect(follow.getByText("sound: at most 15 seconds")).toBeVisible();
  await panel.getByRole("button", { name: "Save alert settings" }).click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  expect(sent).toMatchObject({ alerts: { follow: { image: "a.png", sound: "" } } });
});

test("a streamer adds, orders and saves variants", async ({ page }) => {
  let sent: { alerts: { raid: { randomize: boolean; variants: object[] } } } | undefined;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path !== "/api/channel/alerts") return route.fulfill({ status: 404 });
    if (route.request().method() === "PUT") sent = route.request().postDataJSON();
    return route.fulfill({ json: sent ?? { alerts } });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const panel = page.getByRole("region", { name: "Alert settings" });
  const raid = panel.getByRole("group", { name: "Incoming raid" });
  await raid.getByRole("button", { name: "Add variant" }).click();
  await raid.getByRole("button", { name: "Add variant" }).click();
  const second = raid.getByRole("group", { name: "Variant 2" });
  await second.getByLabel("Minimum viewers").fill("50");
  await second.getByLabel("Message").fill("A crowd from {name}");
  await second.getByRole("button", { name: "Move up" }).click();
  await raid.getByLabel("Randomize").check();
  await raid.getByRole("group", { name: "Variant 2" }).getByLabel("Weight").fill("3");
  await raid.getByRole("group", { name: "Variant 2" }).getByLabel("On", { exact: true }).uncheck();
  await panel.getByRole("button", { name: "Save alert settings" }).click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  expect(sent?.alerts.raid).toMatchObject({
    randomize: true,
    variants: [
      { enabled: true, min_amount: 50, message: "A crowd from {name}", weight: 1 },
      { enabled: false, min_amount: 0, message: "", weight: 3 },
    ],
  });
  // A follow has no amount to ask for.
  const follow = panel.getByRole("group", { name: "New follower" });
  await follow.getByRole("button", { name: "Add variant" }).click();
  await expect(follow.getByLabel(/^Minimum/)).toHaveCount(0);
});

test("the alerts source shows an alert's image and plays its sound", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("zaal.event-source", "saved");
    // Debian's WebKit crashes on a media element it cannot decode, so record what is asked to play.
    window.Audio = class {
      volume = 1;
      src: string;
      constructor(src: string) {
        this.src = src;
      }
      play() {
        document.body.dataset.played = `${this.src} ${this.volume}`;
        return Promise.resolve();
      }
      pause() {}
    } as unknown as typeof Audio;
  });
  const media = {
    image_url: "/api/alert-media/alice/a.png",
    sound_url: "/api/alert-media/alice/a.mp3",
    volume: 40,
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/channel/events/source")
      return route.fulfill({
        json: { token: "source", channel: "events:alice", credential: "saved" },
      });
    if (path === "/api/channel/alerts/source")
      return route.fulfill({ json: { alerts: { ...alerts, follow: { ...setting, ...media } } } });
    if (path === media.image_url) return route.fulfill({ contentType: "image/png", body: png });
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    socket.onMessage((raw) => {
      const command = JSON.parse(String(raw));
      if (!command.connect) return;
      socket.send(
        JSON.stringify({
          id: command.id,
          connect: { client: "source", subs: { "events:alice": {} } },
        }),
      );
      const data = { at: 1, id: "a", type: "follow", value: "River" };
      socket.send(JSON.stringify({ push: { channel: "events:alice", pub: { data } } }));
    });
  });
  await page.goto("/alerts.html");
  await expect(page.getByText("River followed")).toBeVisible();
  await expect(page.locator("#overlay img")).toHaveAttribute("src", media.image_url);
  await expect(page.locator("body")).toHaveAttribute("data-played", `${media.sound_url} 0.4`);
});

test("the alerts source reads its settings at start and on a change", async ({ page }) => {
  let message = "Hello {name}";
  await page.addInitScript(() => localStorage.setItem("zaal.event-source", "saved"));
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/channel/events/source")
      return route.fulfill({
        json: { token: "source", channel: "events:alice", credential: "saved" },
      });
    if (path === "/api/channel/alerts/source")
      return route.fulfill({ json: { alerts: { ...alerts, follow: { ...setting, message } } } });
    return route.fulfill({ status: 404 });
  });
  let publish = (_: object) => {};
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    publish = (data) =>
      socket.send(JSON.stringify({ push: { channel: "events:alice", pub: { data } } }));
    socket.onMessage((raw) => {
      const command = JSON.parse(String(raw));
      if (!command.connect) return;
      socket.send(
        JSON.stringify({
          id: command.id,
          connect: { client: "source", subs: { "events:alice": {} } },
        }),
      );
      publish({ at: 1, id: "a", type: "follow", value: "River" });
    });
  });
  await page.goto("/alerts.html");
  await expect(page.getByText("Hello River")).toBeVisible();
  message = "Ahoy {name}";
  publish({ at: 2, id: "b", type: "alerts.changed" });
  publish({ at: 3, id: "c", type: "follow", value: "Sol" });
  await expect(page.getByText("Ahoy Sol")).toBeVisible();
});
