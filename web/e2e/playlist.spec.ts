import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { publishBarcode, record, stopAll } from "./recording.ts";
import { control } from "./stack.ts";

const children: ChildProcess[] = [];
test.afterEach(() => stopAll(children));

test("share a playlist with a clip and a timed recording", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const run = unique();
  const stream = `list${run}.hang`;
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000 }).toBe(true);
  await signUp(page, `pl_${run}`);
  await page.goto(`${control.webUrl}/playlist.html`);
  await page.getByLabel("Playlist title").fill("Weekend");
  await page.getByRole("button", { name: "Create playlist" }).click();
  await expect(
    page.getByText("Only the owner and invited editors can see this playlist."),
  ).toBeVisible();
  const guest = await browser.newPage();
  await guest.goto(page.url());
  await expect(guest.getByRole("alert")).toHaveText("no such playlist");
  const editor = await browser.newPage();
  const name = `ed_${run}`;
  await signUp(editor, name);
  await page.getByLabel("Editor name").fill(name);
  await page.getByRole("button", { name: "Invite editor" }).click();
  const revoke = page.getByRole("button", { name: `Remove editor ${name}` });
  await expect(revoke).toBeVisible();
  await editor.goto(`${control.webUrl}/playlist.html`);
  await editor.getByRole("link", { name: "Weekend" }).click();
  await expect(editor.getByRole("button", { name: "Add item" })).toBeVisible();
  await expect(editor.getByLabel("Visibility")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Delete playlist" })).toHaveCount(0);
  await page.getByLabel("Visibility").selectOption("unlisted");
  await page.getByLabel("Playlist title").fill("Finals");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: "Finals" })).toBeVisible();
  let recording = "";
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}&live=1`);
        const current = (await response.json()).recordings?.[0];
        recording = current?.id;
        return current?.duration_ms ?? 0;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBeGreaterThan(9000);
  publisher.kill("SIGINT");
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}`);
        return (await response.json()).recordings?.[0]?.id;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBe(recording);
  const made = await page.request.post(`${control.webUrl}/api/clips`, {
    data: { broadcast: stream, recording, start_ms: 0, duration_ms: 5000, title: "Opening" },
  });
  expect(made.status()).toBe(201);
  const clip = await made.json();
  const field = page.getByLabel("Clip or recording link");
  const add = page.getByRole("button", { name: "Add item" });
  await field.fill(clip.page);
  await add.click();
  await expect(page.getByText("Opening", { exact: true })).toBeVisible();
  await field.fill(`/?broadcast=${stream}&recording=${recording}`);
  await page.getByLabel("Start (seconds)").fill("2");
  await page.getByLabel("End (seconds)").fill("6");
  await add.click();
  await expect(page.getByText("2 of 500 items")).toBeVisible();
  await editor.reload();
  await editor.getByRole("button", { name: "Move up" }).last().click();
  await expect(editor.locator(".playlists ol a").first()).toHaveText(/2–6s/);
  await revoke.click();
  await expect(revoke).toHaveCount(0);
  await editor.reload();
  await editor.getByRole("button", { name: "Like", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Unlike", exact: true })).toBeVisible();
  await editor.reload();
  await expect(editor.getByText("1 like", { exact: false })).toBeVisible();
  await expect(editor.getByRole("button", { name: "Add item" })).toHaveCount(0);
  await editor.close();
  await expect(page.locator(".playlists ol a").first()).toHaveText(/2–6s/);
  await guest.reload();
  await expect(guest.getByRole("button", { name: "Add item" })).toHaveCount(0);
  await guest.locator(".playlists ol a").first().click();
  const video = guest.locator("video").first();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 30000 })
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(
      () => video.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 6) < 0.1),
      { timeout: 20000 },
    )
    .toBe(true);
  await guest.close();
});
