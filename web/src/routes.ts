import { watchAddress, watchQuery } from "./watch-url.ts";

// Caddy and Vite serve the application document only on these paths.
// Keep standalone sources, guides, downloads and unknown paths out of the router.
export const legacyPages = new Map([
  ["/index.html", "/"],
  ["/home.html", "/"],
  ["/home", "/"],
  ["/directory.html", "/browse"],
  ["/following.html", "/following"],
  ["/account.html", "/account"],
  ["/category.html", "/category"],
  ["/search.html", "/search"],
  ["/desk.html", "/desk"],
  ["/moderate.html", "/moderate"],
  ["/playlist.html", "/playlists"],
  ["/tag.html", "/tag"],
  ["/channel.html", "/channel"],
  ["/clip.html", "/clips"],
]);

const pages = new Set(legacyPages.values());
export function appPath(path: string) {
  return (
    pages.has(path) ||
    /^\/(?:@[^/]+|clips\/[^/]+)$/.test(path) ||
    watchQuery(path, "") !== undefined
  );
}

// Keep fragments (including account verification) and unrelated query parameters.
// A legacy name or ID is a single path segment, never a redirect destination.
export function canonicalPath(url: URL) {
  const path = url.pathname.replace(/\/$/, "") || "/";
  const clean = legacyPages.get(path) ?? path;
  const query = new URLSearchParams(url.search);
  const key = clean === "/channel" ? "name" : clean === "/clips" ? "id" : undefined;
  const value = key && query.get(key);
  if (key && value && value !== "." && value !== ".." && !query.has("favourites")) {
    query.delete(key);
    const prefix = key === "name" ? "/@" : "/clips/";
    return prefix + encodeURIComponent(value) + (query.size ? `?${query}` : "") + url.hash;
  }
  // Old watch links move to the channel's own path. Broadcasts without one stay as they came.
  if (clean === "/" && query.has("broadcast")) {
    const address = watchAddress(query);
    if (address.startsWith("/watch/")) return address + url.hash;
  }
  return clean + url.search + url.hash;
}
