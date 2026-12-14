// Stream and channel info end to end (#188): a streamer sets a title, category, tags, language,
// the mature flag, about text, a link and a panel on the account page, and the watch page shows
// them in the channel's row and its About section, offline as well as live. The avatar (#386) is
// uploaded, not linked: controld makes it square, keeps it in the bucket and serves it itself.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { sql } from "./database.ts";
import { twoColourPng } from "./images.ts";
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

  // The avatar is not a link to paste any more.
  await expect(form.getByLabel(/avatar/i).and(form.locator("input[type=url]"))).toHaveCount(0);

  await form.getByLabel("Stream title").fill("Any% practice, then viewer races");
  await form.getByLabel("Category").fill("Speedrunning");
  await form.getByLabel("Tags").fill("PB, chill #Retro");
  await form.getByLabel("Language").selectOption({ label: "English" });
  await form.getByLabel(/Mature/).check();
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
  // No avatar was set: the letter shows.
  await expect(bar.locator("img.avatar")).toHaveCount(0);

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

const avatarRoute = (channel: string) => `/api/channels/${channel}/avatar`;

/** The avatar section of the Channel tab. */
const avatarGroup = (page: Page) =>
  page.getByRole("region", { name: "Stream and channel" }).getByRole("group", { name: "Avatar" });

const naturalSize = (img: Locator) =>
  img.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]);

test("a streamer uploads, replaces and removes an avatar that is served from the site", async ({
  page,
  playwright,
}) => {
  const name = `avt_${unique()}`;
  const channel = name.toLowerCase();
  await signUpStreamer(page, name);
  const group = avatarGroup(page);
  const preview = group.getByRole("img", { name: "Your avatar" });
  const choose = (file: { name: string; mimeType: string; buffer: Buffer }) =>
    group.getByLabel("Avatar image file").setInputFiles(file);

  // The limits are written beside the button, and there is no avatar yet.
  await expect(group.getByText(/JPEG, PNG or WebP, up to 2 MB/)).toBeVisible();
  await expect(group.getByText(/at most 300 by 300 pixels/)).toBeVisible();
  await expect(group.getByRole("button", { name: "Upload an image" })).toBeVisible();
  await expect(group.getByRole("button", { name: "Remove avatar" })).toBeHidden();
  await expect(preview).toBeHidden();

  // The bytes decide the type: a vector file named .png is refused, and so is a file over 2 MB.
  await choose({
    name: "me.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  await expect(group.getByRole("alert")).toHaveText("image: need a JPEG, PNG or WebP image");
  await choose({
    name: "big.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(2 * 1024 * 1024 + 1),
  });
  await expect(group.getByRole("alert")).toHaveText("image: at most 2 MB");
  await expect(preview).toBeHidden();
  // The server says so too, to anything that sends one.
  const tooLarge = await page.evaluate(async (path) => {
    const response = await fetch(path, {
      method: "PUT",
      body: new Uint8Array(2 * 1024 * 1024 + 1),
    });
    return { status: response.status, body: await response.json() };
  }, avatarRoute(channel));
  expect(tooLarge).toEqual({ status: 413, body: { error: "image: at most 2 MB" } });

  // A wide picture: red on the left half, blue on the right. The avatar is its middle, square,
  // and shrunk to 300.
  await choose({
    name: "wide.png",
    mimeType: "image/png",
    buffer: twoColourPng(900, 600, [220, 20, 20], [20, 20, 220]),
  });
  await expect(group.getByRole("alert")).toBeHidden();
  await expect(group.getByText("Avatar saved")).toBeVisible();
  await expect(preview).toHaveAttribute(
    "src",
    new RegExp(`^/api/avatars/${channel}/[0-9a-f]{16}\\.jpg$`),
  );
  await expect.poll(() => naturalSize(preview)).toEqual([300, 300]);
  const first = (await preview.getAttribute("src")) as string;

  // Anyone can fetch it, from the site's own address, with the headers of an image that is
  // never opened as a page.
  const anonymous = await playwright.request.newContext({ baseURL: control.webUrl });
  const served = await anonymous.get(first);
  expect(served.status()).toBe(200);
  expect(served.headers()["content-type"]).toBe("image/jpeg");
  expect(served.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(served.headers()["x-content-type-options"]).toBe("nosniff");
  expect(served.headers()["content-security-policy"]).toBe("default-src 'none'; sandbox");
  expect((await (await anonymous.get(`/api/channels/${channel}/info`)).json()).avatar_url).toBe(
    first,
  );

  // It stays after a reload and a save of the rest of the form, and the watch page shows it.
  await page.reload();
  await page.getByRole("tab", { name: "Channel" }).click();
  await expect(preview).toHaveAttribute("src", first);
  const form = page.getByRole("form", { name: "Stream and channel" });
  await form.getByLabel("Stream title").fill("With a face");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();
  await expect(preview).toHaveAttribute("src", first);
  expect((await (await anonymous.get(`/api/channels/${channel}/info`)).json()).avatar_url).toBe(
    first,
  );
  await page.goto(`/?broadcast=${channel}.hang`);
  const shown = page.getByRole("region", { name: "Channel" }).locator("img.avatar");
  await expect(shown).toHaveAttribute("src", first);
  await expect.poll(() => naturalSize(shown)).toEqual([300, 300]);

  // Another picture takes its place under another name, and the old file is gone.
  await page.goto(control.accountUrl);
  await page.getByRole("tab", { name: "Channel" }).click();
  await choose({
    name: "small.png",
    mimeType: "image/png",
    buffer: twoColourPng(120, 80, [20, 200, 20]),
  });
  await expect(preview).not.toHaveAttribute("src", first);
  await expect(preview).toHaveAttribute("src", /\.jpg$/);
  // Smaller than 300: cropped to a square, not scaled up.
  await expect.poll(() => naturalSize(preview)).toEqual([80, 80]);
  const second = (await preview.getAttribute("src")) as string;
  expect((await anonymous.get(first)).status()).toBe(404);
  expect((await anonymous.get(second)).status()).toBe(200);

  // Removing leaves none, and the file is gone too.
  await group.getByRole("button", { name: "Remove avatar" }).click();
  await expect(group.getByText("Avatar removed")).toBeVisible();
  await expect(preview).toBeHidden();
  await expect(group.getByRole("button", { name: "Remove avatar" })).toBeHidden();
  expect((await (await anonymous.get(`/api/channels/${channel}/info`)).json()).avatar_url).toBe("");
  expect((await anonymous.get(second)).status()).toBe(404);
  await page.reload();
  await page.getByRole("tab", { name: "Channel" }).click();
  await expect(group.getByRole("button", { name: "Upload an image" })).toBeVisible();
  await expect(preview).toBeHidden();
  await anonymous.dispose();
});

test("only the channel's streamer changes its avatar", async ({ browser, page, playwright }) => {
  const name = `own_${unique()}`;
  const channel = name.toLowerCase();
  await signUpStreamer(page, name);
  await avatarGroup(page)
    .getByLabel("Avatar image file")
    .setInputFiles({
      name: "me.png",
      mimeType: "image/png",
      buffer: twoColourPng(64, 64, [9, 9, 9]),
    });
  const preview = avatarGroup(page).getByRole("img", { name: "Your avatar" });
  await expect(preview).toBeVisible();
  const mine = (await preview.getAttribute("src")) as string;

  // Another streamer, signed in on their own browser, gets 403 for both, and no session 401.
  const other = await (await browser.newContext()).newPage();
  await signUpStreamer(other, `oth_${unique()}`);
  for (const method of ["PUT", "DELETE"]) {
    const refused = await other.evaluate(
      async ([path, verb]) => {
        const response = await fetch(path, {
          method: verb,
          body: verb === "PUT" ? new Uint8Array([1, 2, 3]) : undefined,
        });
        return { status: response.status, body: await response.json() };
      },
      [avatarRoute(channel), method],
    );
    expect(refused.status, method).toBe(403);
  }
  await other.context().close();
  const anonymous = await playwright.request.newContext({ baseURL: control.webUrl });
  expect((await anonymous.put(avatarRoute(channel), { data: Buffer.from([1]) })).status()).toBe(
    401,
  );
  expect((await anonymous.delete(avatarRoute(channel))).status()).toBe(401);

  // It is still the streamer's.
  expect((await (await anonymous.get(`/api/channels/${channel}/info`)).json()).avatar_url).toBe(
    mine,
  );
  expect((await anonymous.get(mine)).status()).toBe(200);
  await anonymous.dispose();
});

test("an avatar URL pasted before uploads shows until the streamer uploads one", async ({
  page,
  playwright,
}) => {
  const pasted = "https://images.example/old.png";
  await page.route("https://images.example/**", (route) =>
    route.fulfill({ contentType: "image/png", body: twoColourPng(2, 2, [90, 90, 90]) }),
  );
  const name = `old_${unique()}`;
  const channel = name.toLowerCase();
  await signUpStreamer(page, name);
  // What the channel saved before: no route writes the column now.
  await sql(
    `INSERT INTO channel_info (user_id, avatar_url) SELECT id, '${pasted}' FROM users WHERE lower(name) = '${channel}'
     ON CONFLICT (user_id) DO UPDATE SET avatar_url = EXCLUDED.avatar_url`,
  );
  await page.reload();
  await page.getByRole("tab", { name: "Channel" }).click();

  const group = avatarGroup(page);
  const preview = group.getByRole("img", { name: "Your avatar" });
  await expect(preview).toHaveAttribute("src", pasted);
  await expect(group.getByRole("button", { name: "Upload a new image" })).toBeVisible();
  // The field to paste into is gone.
  await expect(page.getByLabel("Avatar image URL")).toHaveCount(0);

  // Saving the form leaves it as it was, and so does an old client that sends another one.
  const form = page.getByRole("form", { name: "Stream and channel" });
  await form.getByLabel("Stream title").fill("Still the old face");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();
  const anonymous = await playwright.request.newContext({ baseURL: control.webUrl });
  const info = () => anonymous.get(`/api/channels/${channel}/info`).then((r) => r.json());
  expect((await info()).avatar_url).toBe(pasted);
  const old = await page.evaluate(async (path) => {
    const response = await fetch(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Still the old face",
        avatar_url: "https://images.example/new.png",
      }),
    });
    return response.status;
  }, `/api/channels/${channel}/info`);
  expect(old).toBe(200);
  expect((await info()).avatar_url).toBe(pasted);

  // The watch page shows it, and an upload replaces it.
  await page.goto(`/?broadcast=${channel}.hang`);
  await expect(page.getByRole("region", { name: "Channel" }).locator("img.avatar")).toHaveAttribute(
    "src",
    pasted,
  );
  await page.goto(control.accountUrl);
  await page.getByRole("tab", { name: "Channel" }).click();
  await group.getByLabel("Avatar image file").setInputFiles({
    name: "new.png",
    mimeType: "image/png",
    buffer: twoColourPng(50, 50, [1, 2, 3]),
  });
  await expect(preview).toHaveAttribute("src", new RegExp(`^/api/avatars/${channel}/`));
  expect((await info()).avatar_url).toMatch(new RegExp(`^/api/avatars/${channel}/`));

  // Removing the upload leaves none, not the pasted URL again.
  await group.getByRole("button", { name: "Remove avatar" }).click();
  await expect(preview).toBeHidden();
  expect((await info()).avatar_url).toBe("");
  await anonymous.dispose();
});
