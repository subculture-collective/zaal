// The `test` of the light suite. Every page it opens gets the API from data.ts, as a signed-out
// viewer, and nothing leaves the machine. A request no fixture answers, or an error the page does
// not catch, fails the test.
import path from "node:path";
import { type BrowserContext, test as base, expect, type Page, type Route } from "@playwright/test";
import { channels, clip, recording, replay } from "./data.ts";

export { expect };

const media = path.join(import.meta.dirname, "media");

export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page, baseURL }, use, testInfo) => {
      const problems: string[] = [];
      const console: string[] = [];
      page.on("pageerror", (error) => {
        // What WebKit says of a request that a reload cut off. Requests to other sites are caught below.
        if (error.message.endsWith("due to access control checks.")) return;
        problems.push(`page error: ${error.message}`);
      });
      page.on("console", (message) => console.push(`${message.type()}: ${message.text()}`));
      await serve(page, new URL(baseURL as string).origin, problems);
      await use(problems);
      if (testInfo.status !== testInfo.expectedStatus || problems.length) {
        await testInfo.attach("console", { body: console.join("\n"), contentType: "text/plain" });
      }
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

async function serve(page: Page, origin: string, problems: string[]) {
  await page.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      problems.push(`request outside the app: ${url.href}`);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (await answer(route, url)) return;
    problems.push(`no fixture for ${route.request().method()} ${url.pathname}${url.search}`);
    return route.fulfill({ status: 404, json: { error: "no fixture" } });
  });
  await chatSocket(page.context(), { "chat:replay": { messages: replay } });
}

/** Chat methods whose real answer is a list. The desk loads every section at once, so a stub
 *  that answered these with an object would make a panel throw and take the page down. */
const lists = ["chat:catches", "chat:moderators", "chat:appeals"];

/** Centrifugo's JSON protocol as far as the pages need it: connecting, subscribing to a silent
 *  channel, and `replies` by RPC method; a function is given the call's data, and may answer later
 *  with a promise, or refuse with one that rejects with an error reply. Methods not in `replies` get an empty list or an empty object, as their real answer would be. */
export async function chatSocket(target: Page | BrowserContext, replies: Record<string, unknown>) {
  await target.routeWebSocket(/\/connection\/websocket/, (socket) => {
    socket.onMessage((message) => {
      for (const line of String(message).split("\n").filter(Boolean)) {
        const command = JSON.parse(line);
        if (command.connect) {
          socket.send(JSON.stringify({ id: command.id, connect: { client: "light" } }));
        } else if (command.subscribe) {
          socket.send(JSON.stringify({ id: command.id, subscribe: {} }));
        } else if (command.rpc) {
          const found =
            replies[command.rpc.method] ?? (lists.includes(command.rpc.method) ? [] : {});
          const reply = typeof found === "function" ? found(command.rpc.data) : found;
          Promise.resolve(reply).then(
            (data) => socket.send(JSON.stringify({ id: command.id, rpc: { data } })),
            (error) => socket.send(JSON.stringify({ id: command.id, error })),
          );
        }
      }
    });
  });
}

/** Answers one API request, or returns false. */
async function answer(route: Route, url: URL): Promise<boolean> {
  const { pathname, searchParams: query } = url;
  const json = async (body: unknown, status = 200) => {
    await route.fulfill({ status, json: body });
    return true;
  };

  const file = /^\/api\/vods\/alice\.hang\/20260110T180000Z\/((?:(?:video|audio)\/)?[\w.]+)$/.exec(
    pathname,
  );
  if (file) {
    const type = file[1].endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4";
    await route.fulfill({ path: path.join(media, file[1]), contentType: type });
    return true;
  }

  // Signed out, so chat reads as a guest.
  if (["/api/me", "/api/me/follow-alerts", "/api/follows", "/api/chat/token"].includes(pathname)) {
    return json({ error: "not signed in" }, 401);
  }
  if (pathname === "/api/chat/gateways") return json({ gateways: [] });
  if (pathname === "/api/auth/sign-up/status") return json({ open: true });
  // The desk's saved layouts, for the tests that sign in their own way: nothing saved, so the
  // Live controls section opens the Standard layout.
  if (pathname === "/api/desk/layouts" && route.request().method() === "GET") {
    return json({ active: "", layouts: [] });
  }
  if (pathname === "/api/directory") return json({ channels });
  if (pathname === "/api/directory/heartbeat" || pathname === "/api/qoe") {
    await route.fulfill({ status: 204 });
    return true;
  }
  if (pathname === "/api/vods") {
    const broadcast = query.get("broadcast");
    if (broadcast) return json({ recordings: broadcast === "alice.hang" ? [recording] : [] });
    return json({ recordings: [{ ...recording, broadcast: "alice.hang" }] });
  }
  if (pathname === "/api/highlights") return json({ highlights: [] });
  if (pathname === "/api/channel/recording-retention")
    return json({ days: 30, platform_days: 30, warn: true, recordings: {}, soon: [] });
  if (pathname === "/api/channel/youtube")
    return json({ available: true, channel: null, auto: false, privacy: "private", uploads: {} });
  if (pathname === "/api/clips") {
    const channel = query.get("channel");
    return json({ clips: !channel || channel === clip.broadcast ? [clip] : [] });
  }
  if (pathname === "/api/search") return json(search(query.get("q") ?? ""));
  if (pathname === "/api/auth/sign-up/status") return json({ open: true });

  const info = /^\/api\/channels\/(\w+)\/info$/.exec(pathname);
  if (info) {
    const live = channels.find((channel) => channel.name === info[1]);
    if (!live) return json({ error: "no such channel" }, 404);
    return json({
      followers: 3,
      title: live.title,
      category: live.category,
      tags: live.tags,
      language: live.language,
      mature: live.mature,
      avatar_url: "",
      about: `${live.name} is a made-up streamer.`,
      rules: "",
      rules_version: 0,
      accent: "",
      banner_url: "",
      links: [],
      panels: [],
    });
  }
  if (/^\/api\/channels\/\w+\/clip-access$/.test(pathname)) return json({ allowed: true });
  if (pathname === "/api/channel/clip-settings")
    return json({ enabled: true, who: "everyone", follow_days: 0 });
  if (/^\/api\/channels\/\w+\/featured$/.test(pathname))
    return json({ featured: null, suggested: [] });
  if (pathname === "/api/playlists") return json({ playlists: [], signed_in: false });
  // The parts of a channel that these channels have nothing in.
  const part = /^\/api\/(?:channels\/\w+\/(\w+)|(giveaways|polls)\/\w+)$/.exec(pathname);
  switch (part?.[1] ?? part?.[2]) {
    case "emotes":
      return json({ emotes: [] });
    case "prediction":
    case "giveaways":
    case "polls":
      return json(null);
    case "levels":
    case "schedule":
    case "suggestions":
      return json({ error: "not set up" }, 404);
  }
  return false;
}

/** As GET /api/search: the channels and categories whose name holds the term. */
function search(term: string) {
  const has = (name: string) => term !== "" && name.toLowerCase().includes(term.toLowerCase());
  const found = channels.filter((channel) => has(channel.name));
  return {
    query: term,
    suggestions: [],
    channels: found.map(({ name, broadcast, viewers }) => ({
      name,
      broadcast,
      live: true,
      viewers,
    })),
    live: found.map(({ name, broadcast, viewers }) => ({ name, broadcast, viewers })),
    categories: [...new Set(channels.map((channel) => channel.category))]
      .filter(has)
      .map((name) => ({ name, slug: name.toLowerCase(), channels: 1, viewers: 1 })),
    clips: [],
  };
}
