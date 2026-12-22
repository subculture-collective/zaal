// The desk's list of OBS sources: an address and preview for each, and the pairing code.
import { expect, test } from "./api.ts";

const names = [
  "Alerts",
  "Chat",
  "Goals",
  "Poll",
  "Prediction",
  "Presentation",
  "Link deck",
  "Clip room",
];

test("the desk lists every source and replaces the pairing", async ({ page }) => {
  const calls: string[] = [];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path === "/api/channel/events/pair") {
      calls.push(route.request().method());
      return route.request().method() === "DELETE"
        ? route.fulfill({ status: 204 })
        : route.fulfill({ json: { code: "ONEUSE" } });
    }
    // The rest of the desk says it could not load, which this test does not read.
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const list = page.getByRole("region", { name: "OBS sources" });
  await expect(list.getByRole("heading", { level: 3 })).toHaveText(names);
  for (const name of names)
    await expect(list.getByRole("button", { name: `Copy ${name} address` })).toBeVisible();
  await expect(list.getByLabel("Prediction address", { exact: true })).toHaveValue(
    /\/prediction\.html\?channel=alice$/,
  );

  await list.getByRole("button", { name: "Get pairing code" }).click();
  await expect(list.getByLabel("Pairing code", { exact: true })).toHaveValue("ONEUSE");
  page.once("dialog", (dialog) => dialog.accept());
  await list.getByRole("button", { name: "Replace pairing" }).click();
  await expect(list.getByText(/Old pairing ended/)).toBeVisible();
  expect(calls).toEqual(["POST", "DELETE", "POST"]);
});

for (const [page_, text] of [
  ["alerts.html", "River followed"],
  ["overlay.html?broadcast=alice.hang", "Welcome to the show!"],
  ["goals.html", "Followers · 72 / 100"],
  ["poll.html", "Poll · What should we play next?"],
  ["prediction.html?channel=alice", "Will we beat the boss tonight?"],
  ["presentation.html", "Evening session"],
  ["deck-overlay.html", "Now playing · A song for the evening"],
  ["cliproom.html", "Now showing · A great catch"],
]) {
  test(`${page_.split("?")[0]} shows a sample without pairing`, async ({ page }) => {
    const url = new URL(page_, "http://source.invalid/");
    url.searchParams.set("demo", "1");
    await page.goto(url.pathname + url.search);
    await expect(page.getByText(text)).toBeVisible();
  });
}
