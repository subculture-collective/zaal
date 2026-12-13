// Stream and channel info end to end (#188): a streamer sets a title, category, tags, language,
// the mature flag, an avatar, about text, a link and a panel on the account page, and the watch
// page shows them in the channel's row and its About section, offline as well as live.
import { expect, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

// A 1x1 PNG, served for the images the streamer links to, which the test has no internet for.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

test("the watch page shows what the streamer says about the stream", async ({
  page,
  playwright,
}) => {
  await page.route("https://images.example/**", (route) =>
    route.fulfill({ contentType: "image/png", body: png }),
  );
  const name = `info_${unique()}`;
  const channel = name.toLowerCase();
  await signUpStreamer(page, name);
  const section = page.getByRole("region", { name: "Stream and channel" });
  const form = section.getByRole("form", { name: "Stream and channel" });

  // A rule the server keeps: images must be https.
  await form.getByLabel("Avatar image URL").fill("http://images.example/me.png");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("alert")).toHaveText(
    "avatar_url: an https:// URL of at most 500 characters",
  );

  await form.getByLabel("Stream title").fill("Any% practice, then viewer races");
  await form.getByLabel("Category").fill("Speedrunning");
  await form.getByLabel("Tags").fill("PB, chill #Retro");
  await form.getByLabel("Language").selectOption({ label: "English" });
  await form.getByLabel(/Mature/).check();
  await form.getByLabel("Avatar image URL").fill("https://images.example/me.png");
  await form.getByLabel("About").fill("I run platformers.\nMostly at night.");
  await form.getByLabel("Chat rules").fill("  Be kind.\nNo spoilers.  ");
  await form.getByRole("button", { name: "Add a link" }).click();
  await form.getByLabel("Label").fill("Schedule");
  await form.getByLabel("URL", { exact: true }).fill("https://example.com/schedule");
  await form.getByRole("button", { name: "Add a panel" }).click();
  const panel = form.getByRole("group", { name: "Panel 1" });
  await panel.getByLabel("Title").fill("Rules");
  await panel.getByLabel("Text").fill("Be kind. No spoilers.");
  await panel.getByLabel("Image URL").fill("https://images.example/rules.png");
  await panel.getByLabel("Link URL").fill("https://example.com/rules");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("alert")).toBeHidden();
  await expect(form.getByText("Saved")).toBeVisible();
  // The server tidied the tags.
  await expect(form.getByLabel("Tags")).toHaveValue("PB, chill, Retro");

  // Anyone can read it.
  const anonymous = await playwright.request.newContext({ baseURL: control.webUrl });
  const read = await anonymous.get(`/api/channels/${channel}/info`);
  expect(read.status()).toBe(200);
  expect(await read.json()).toMatchObject({
    title: "Any% practice, then viewer races",
    category: "Speedrunning",
    tags: ["PB", "chill", "Retro"],
    language: "en",
    mature: true,
    // Trimmed, and the first rules are version 1.
    rules: "Be kind.\nNo spoilers.",
    rules_version: 1,
  });
  await anonymous.dispose();

  // It stays after a reload.
  await page.reload();
  await expect(form.getByLabel("Stream title")).toHaveValue("Any% practice, then viewer races");
  await expect(form.getByLabel("Chat rules")).toHaveValue("Be kind.\nNo spoilers.");

  // The rules are limited to 500 characters, by the form and by the server; a save that leaves
  // them as they are keeps their version, and an edit counts.
  await expect(form.getByLabel("Chat rules")).toHaveAttribute("maxlength", "500");
  // From the page, which holds the session on its own host.
  const tooLong = await page.evaluate(async (path) => {
    const response = await fetch(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rules: "r".repeat(501) }),
    });
    return { status: response.status, body: await response.json() };
  }, `/api/channels/${channel}/info`);
  expect(tooLong).toEqual({
    status: 400,
    body: { error: "rules: at most 500 characters; this has 501" },
  });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();
  expect(
    (await (await page.request.get(`/api/channels/${channel}/info`)).json()).rules_version,
  ).toBe(1);
  await form.getByLabel("Chat rules").fill("Be kind.");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();
  expect(
    (await (await page.request.get(`/api/channels/${channel}/info`)).json()).rules_version,
  ).toBe(2);

  // The channel is offline; its row and About section show the info anyway.
  await page.goto(`/?broadcast=${channel}.hang`);
  const bar = page.getByRole("region", { name: "Channel" });
  await expect(bar.getByRole("heading", { name })).toBeVisible();
  await expect(bar.getByText("Any% practice, then viewer races")).toBeVisible();
  const tags = bar.getByRole("list", { name: "About the stream" });
  await expect(tags.getByRole("listitem")).toHaveText([
    "Speedrunning",
    "Mature",
    "English",
    "PB",
    "chill",
    "Retro",
  ]);
  const avatar = bar.locator("img.avatar");
  await expect(avatar).toHaveAttribute("src", "https://images.example/me.png");
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

  const about = page.getByRole("region", { name: `About ${name}` });
  await expect(about.getByText("I run platformers.")).toBeVisible();
  const link = about.getByRole("link", { name: "Schedule" });
  await expect(link).toHaveAttribute("href", "https://example.com/schedule");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await expect(about.getByRole("heading", { name: "Rules" })).toBeVisible();
  await expect(about.getByText("Be kind. No spoilers.")).toBeVisible();
  await expect(about.getByRole("img", { name: "Rules" })).toHaveAttribute(
    "src",
    "https://images.example/rules.png",
  );
});
