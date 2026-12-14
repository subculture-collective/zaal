// Channel avatars wherever channels are listed (#364): a streamer uploads one (#386), and the
// sidebar, the Following page, the watch page's rail, Browse's cards, the bell, the search box's
// suggestions and the search page show it as an image. A channel with none, or whose image does
// not load, shows its initial. The lists' own answers come from the real control plane; only
// what is live is made up by the test, because a stream is not needed to draw a card.
import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { sql } from "./database.ts";
import { twoColourPng } from "./images.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

const site = (path: string) => `${control.webUrl}${path}`;

/** Makes a streamer, signs the page in as them and uploads an avatar; returns its address. */
async function streamerWithAvatar(page: Page, channel: string): Promise<string> {
  await signUpStreamer(page, channel);
  const png = [...twoColourPng(120, 120, [220, 20, 20], [20, 20, 220])];
  const url = await page.evaluate(
    async ([path, bytes]) => {
      const response = await fetch(path as string, {
        method: "PUT",
        body: new Uint8Array(bytes as number[]),
      });
      return ((await response.json()) as { avatar_url: string }).avatar_url;
    },
    [`/api/channels/${channel}/avatar`, png] as const,
  );
  expect(url).toMatch(new RegExp(`^/api/avatars/${channel}/[0-9a-f]{16}\\.jpg$`));
  return url;
}

/** A second browser, signed in as a new viewer who follows these channels. */
async function followerOf(browser: import("@playwright/test").Browser, ...channels: string[]) {
  const page = await (await browser.newContext()).newPage();
  await signUp(page, `fan_${unique()}`);
  for (const channel of channels) {
    const status = await page.evaluate(
      async (path) => (await fetch(path, { method: "PUT" })).status,
      `/api/channels/${channel}/follow`,
    );
    expect(status).toBe(204);
  }
  return page;
}

/** An image that decoded, not a broken one. */
const loaded = (img: ReturnType<Page["locator"]>) =>
  expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);

test("an uploaded avatar shows in every list, and a channel without one shows its initial", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const channel = `avf_${unique()}`;
  const plain = `zed_${unique()}`;
  const avatar = await streamerWithAvatar(page, channel);
  // The second streamer saves nothing: no avatar at all.
  const other = await (await browser.newContext()).newPage();
  await signUpStreamer(other, plain);
  const fan = await followerOf(browser, channel, plain);
  await fan.setViewportSize({ width: 1280, height: 800 });

  // Followed channels in the sidebar, offline ones behind Show more, and the Following page.
  await fan.goto(site("/directory.html"));
  const side = fan.getByRole("navigation", { name: "Sidebar" });
  await side.getByRole("button", { name: "Show more" }).click();
  const row = side.getByRole("link", { name: new RegExp(`^${channel}`) });
  await expect(row.locator("img")).toHaveAttribute("src", avatar);
  await loaded(row.locator("img"));
  // No avatar: the initial in the same circle, and no image.
  const bare = side.getByRole("link", { name: new RegExp(`^${plain}`) });
  await expect(bare.locator("img")).toHaveCount(0);
  await expect(bare.locator(".side-badge")).toHaveText("Z");
  await expect(row.locator(".side-badge")).toHaveJSProperty("tagName", "IMG");
  const sizes = await Promise.all(
    [row, bare].map((link) =>
      link.locator(".side-badge").evaluate((el) => [el.clientWidth, el.clientHeight]),
    ),
  );
  expect(sizes[0]).toEqual(sizes[1]);

  await fan.goto(site("/following.html"));
  const offline = fan.getByRole("list", { name: "Followed channels that are offline" });
  await expect(
    offline.getByRole("listitem").filter({ hasText: channel }).locator("img"),
  ).toHaveAttribute("src", avatar);
  await expect(offline.getByRole("listitem").filter({ hasText: plain }).locator("img")).toHaveCount(
    0,
  );

  // Search: the suggestions under the top bar's field, then the page's Best match and results.
  const field = fan.getByRole("combobox", { name: "Search Zaal" });
  await field.fill(channel);
  const option = fan.getByRole("option", { name: new RegExp(`^${channel}, Channel`) });
  await expect(option.locator("img")).toHaveAttribute("src", avatar);
  await fan.goto(site(`/search.html?q=${channel}`));
  await expect(fan.getByRole("region", { name: "Best match" }).locator("img")).toHaveAttribute(
    "src",
    avatar,
  );
  const hits = fan.getByRole("list", { name: "Channels results" });
  await expect(hits.locator("img")).toHaveAttribute("src", avatar);
  await fan.goto(site(`/search.html?q=${plain}`));
  await expect(fan.getByRole("region", { name: "Best match" }).locator("img")).toHaveCount(0);
  await expect(fan.getByRole("region", { name: "Best match" }).locator(".badge")).toHaveText("Z");

  // What is live is made up: the real follow list, with every channel live.
  await fan.route("**/api/follows", async (route) => {
    const real = await route.fetch();
    const body = (await real.json()) as { channels: Record<string, unknown>[] };
    await route.fulfill({
      response: real,
      json: {
        channels: body.channels.map((c) => ({
          ...c,
          live: true,
          viewers: 2,
          started_at: "2026-12-13T10:00:00Z",
        })),
      },
    });
  });
  await fan.goto(site("/directory.html"));
  const liveRow = fan
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: new RegExp(`^${channel}`) });
  await expect(liveRow.locator("img")).toHaveAttribute("src", avatar);
  // Collapsed, the rail keeps the avatar, with the live dot on it.
  await fan.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect(liveRow.locator("img")).toHaveAttribute("src", avatar);
  await expect(liveRow.locator(".side-face")).toBeVisible();
  // The hover card names the channel beside its avatar.
  await liveRow.hover();
  await expect(fan.getByRole("tooltip").locator("img")).toHaveAttribute("src", avatar);
  await fan.keyboard.press("Escape");

  // The bell.
  await fan.getByRole("button", { name: /^Notifications/ }).click();
  await expect(
    fan
      .getByRole("menuitem")
      .filter({ hasText: `${channel} is live` })
      .locator("img"),
  ).toHaveAttribute("src", avatar);
  await expect(
    fan
      .getByRole("menuitem")
      .filter({ hasText: `${plain} is live` })
      .locator("img"),
  ).toHaveCount(0);

  // The live cards on Browse, and the channel's page header.
  await fan.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            name: channel,
            broadcast: `${channel}.hang`,
            viewers: 2,
            started_at: "2026-12-13T10:00:00Z",
            title: "With a face",
            category: "",
            tags: [],
            language: "",
            mature: false,
            avatar_url: avatar,
          },
        ],
      },
    }),
  );
  await fan.goto(site("/directory.html?tab=live"));
  const card = fan.getByRole("list", { name: "Live channels" }).getByRole("listitem");
  await expect(card.locator(".card-meta img")).toHaveAttribute("src", avatar);
  await loaded(card.locator(".card-meta img"));
  // And on the watch page's channel rail.
  await fan.goto(site(`/?broadcast=${channel}.hang`));
  await expect(
    fan.getByRole("navigation", { name: "Live channels" }).locator("img"),
  ).toHaveAttribute("src", avatar);
  await fan.goto(site(`/channel.html?name=${channel}`));
  await expect(fan.locator(".channel-avatar img")).toHaveAttribute("src", avatar);
  await loaded(fan.locator(".channel-avatar img"));
});

test("an image that does not load falls back to the initial, in the same circle", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const channel = `brk_${unique()}`;
  await signUpStreamer(page, channel);
  // A URL pasted before uploads existed, to a file that is not there.
  await sql(
    `INSERT INTO channel_info (user_id, avatar_url)
     SELECT id, 'https://images.example/gone.png' FROM users WHERE lower(name) = '${channel}'`,
  );
  const fan = await followerOf(browser, channel);
  await fan.route("https://images.example/**", (route) => route.fulfill({ status: 404, body: "" }));
  await fan.goto(site("/directory.html"));
  const side = fan.getByRole("navigation", { name: "Sidebar" });
  await side.getByRole("button", { name: "Show more" }).click();
  const row = side.getByRole("link", { name: new RegExp(`^${channel}`) });
  await expect(row.locator(".side-badge")).toHaveText("B");
  await expect(row.locator("img")).toHaveCount(0);
  const box = await row.locator(".side-badge").evaluate((el) => [el.clientWidth, el.clientHeight]);
  expect(box).toEqual([26, 26]);
});
