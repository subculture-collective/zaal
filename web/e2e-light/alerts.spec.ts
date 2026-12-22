// Alert settings: the desk's editor, and the paired alerts source that reads them.
import type { Page, Route } from "@playwright/test";
import { defaultStyle } from "../src/alert-settings.ts";
import { expect, test } from "./api.ts";

const setting = {
  enabled: true,
  seconds: 6,
  message: "",
  image: "",
  sound: "",
  volume: 100,
  style: defaultStyle,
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

interface Sent {
  alerts: Record<string, Record<string, unknown>>;
}

/** The alert in the editor's preview. Its frame loads once it is near the screen. */
async function previewed(page: Page) {
  await page.getByTitle("Alert preview").scrollIntoViewIfNeeded();
  return page.frameLocator('iframe[title="Alert preview"]').locator("#overlay > div");
}

/** Opens the desk's alert editor, answering its own requests and recording what is saved. */
async function editor(page: Page, files: Record<string, Parameters<Route["fulfill"]>[0]> = {}) {
  const sent: { body?: Sent } = {};
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (files[path]) return route.fulfill(files[path]);
    if (path !== "/api/channel/alerts") return route.fulfill({ status: 404 });
    if (route.request().method() === "PUT") sent.body = route.request().postDataJSON();
    return route.fulfill({ json: sent.body ?? { alerts } });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const panel = page.getByRole("region", { name: "Alert settings" });
  return { panel, sent, save: panel.getByRole("button", { name: "Save alert settings" }) };
}

test("a streamer changes an alert on the desk, and sees it in the preview", async ({ page }) => {
  const { panel, sent, save } = await editor(page);
  const card = await previewed(page);
  await expect(card).toHaveText("River followed");
  await expect(save).toBeDisabled();
  // Through the frame shows the chosen background.
  await expect(page.getByTitle("Alert preview")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await panel.getByLabel("Seconds on screen").fill("12");
  await panel.getByLabel("Message").fill("Welcome, {name}");
  await expect(card).toHaveText("Welcome, River");
  await panel.getByLabel("Font").selectOption("mono");
  await panel.getByLabel("Text size, pixels").fill("40");
  await panel.getByLabel("Text colour").fill("#ff0000");
  await panel.getByLabel("Background opacity").fill("50");
  await panel.getByLabel("Animation in").selectOption("slide-up");
  await expect(card).toHaveCSS("font-size", "40px");
  await expect(card).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(card).toHaveCSS("background-color", "rgba(22, 21, 35, 0.5)");
  await panel.getByRole("button", { name: "Play alert" }).click();
  await expect(card).toHaveText("Welcome, River");
  await panel.getByLabel("Preview background").selectOption("white");
  await panel.getByLabel("Event").selectOption("poll");
  await expect(card).toHaveText("Pizza won the poll with 12 votes");
  await panel.getByLabel("Show").check();
  await save.click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  await expect(save).toBeDisabled();
  expect(sent.body).toEqual({
    alerts: {
      ...alerts,
      follow: {
        ...setting,
        seconds: 12,
        message: "Welcome, {name}",
        style: {
          ...defaultStyle,
          font: "mono",
          size: 40,
          color: "#ff0000",
          opacity: 50,
          in: "slide-up",
        },
      },
      poll: { ...setting, enabled: true },
    },
  });
  await expect(panel.getByLabel("Browser source address", { exact: true })).toHaveValue(
    /\/alerts\.html$/,
  );
});

test("unsaved changes can be discarded, and leaving with them asks first", async ({ page }) => {
  const { panel } = await editor(page);
  const message = panel.getByLabel("Message");
  const discard = panel.getByRole("button", { name: "Discard changes" });
  await message.fill("Hi");
  await discard.click();
  await expect(message).toHaveValue("");
  await expect(discard).toBeDisabled();

  await message.fill("Hi");
  const asked: string[] = [];
  let leave = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (leave ? dialog.accept() : dialog.dismiss());
  });
  // Another section keeps the draft, so it does not ask.
  const sections = page.getByRole("navigation", { name: "Desk sections" });
  await sections.getByRole("link", { name: "Trends" }).click();
  await sections.getByRole("link", { name: "Overlays" }).click();
  await expect(message).toHaveValue("Hi");
  expect(asked).toEqual([]);
  await sections.getByRole("link", { name: "Account settings" }).click();
  await expect.poll(() => asked).toEqual(["Leave without saving your alert changes?"]);
  await expect(page).toHaveURL(/\/desk#overlays$/);
  leave = true;
  await sections.getByRole("link", { name: "Account settings" }).click();
  await expect(page).toHaveURL(/\/account$/);
});

// A 1x1 transparent PNG.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("a streamer gives an alert an image and a sound", async ({ page }) => {
  const image = "/api/alert-media/alice/a.png";
  const { panel, sent, save } = await editor(page, {
    "/api/channel/alerts/image": { json: { file: "a.png", url: image } },
    "/api/channel/alerts/sound": { status: 400, json: { error: "sound: at most 15 seconds" } },
    [image]: { contentType: "image/png", body: png },
  });
  await panel
    .getByLabel("New follower image file")
    .setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
  await expect(panel.getByRole("img", { name: "New follower alert" })).toBeVisible();
  // The button stands in for the picker.
  await expect(panel.getByLabel("New follower image file")).toBeHidden();
  const card = await previewed(page);
  await expect(card.locator("img")).toHaveAttribute("src", image);
  await panel
    .getByLabel("New follower sound file")
    .setInputFiles({ name: "a.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("long") });
  await expect(panel.getByText("sound: at most 15 seconds")).toBeVisible();
  await save.click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  expect(sent.body).toMatchObject({ alerts: { follow: { image: "a.png", sound: "" } } });
});

test("a streamer adds, orders and saves variants", async ({ page }) => {
  const { panel, sent, save } = await editor(page);
  await panel.getByLabel("Event").selectOption("raid");
  const list = panel.getByRole("list", { name: "Alerts" });
  await panel.getByRole("button", { name: "Add variant" }).click();
  await panel.getByRole("button", { name: "Add variant" }).click();
  await expect(list.getByRole("button", { name: "Variant 2" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.getByLabel("Minimum viewers").fill("50");
  await panel.getByLabel("Message").fill("A crowd from {name}, {amount} strong");
  const card = await previewed(page);
  await expect(card).toHaveText("A crowd from River, 50 strong");
  await panel.getByRole("button", { name: "Move up" }).click();
  await expect(panel.getByRole("group", { name: "Incoming raid variant 1" })).toBeVisible();
  await panel.getByLabel("Randomize by weight").check();
  await list.getByRole("button", { name: "Variant 2" }).click();
  await panel.getByLabel("Weight", { exact: true }).fill("3");
  await panel.getByLabel("On", { exact: true }).uncheck();
  await save.click();
  await expect(panel.getByText("Alert settings saved.")).toBeVisible();
  expect(sent.body?.alerts.raid).toMatchObject({
    randomize: true,
    variants: [
      { enabled: true, min_amount: 50, message: "A crowd from {name}, {amount} strong", weight: 1 },
      { enabled: false, min_amount: 0, message: "", weight: 3 },
    ],
  });
  await panel.getByRole("button", { name: "Remove variant" }).click();
  await expect(list.getByRole("button")).toHaveCount(2);
  // A follow has no amount to ask for.
  await panel.getByLabel("Event").selectOption("follow");
  await panel.getByRole("button", { name: "Add variant" }).click();
  await expect(panel.getByLabel(/^Minimum/)).toHaveCount(0);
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
