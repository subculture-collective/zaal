// Alert settings: the desk's form, and the paired alerts source that reads them.
import { expect, test } from "./api.ts";

const setting = { enabled: true, seconds: 6, message: "" };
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
      follow: { enabled: true, seconds: 12, message: "Welcome, {name}" },
      poll: { ...setting, enabled: true },
    },
  });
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
