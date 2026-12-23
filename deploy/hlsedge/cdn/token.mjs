// The token check of control/hlsedge for a CDN that runs JavaScript in front of its cache, with
// nothing but web standards. bunny.mjs uses it.
//
// The token leaves the URL before the cache looks the file up, so every viewer shares one
// copy, and goes back in for the origin, which is the edge on the production server and checks
// it again. So the origin needs no secret of the CDN's, and is open to nobody.

const HEADER = "x-hls-token";
// The origin may get the request 20 s later (control/hlsedge) and by another clock.
const MARGIN_S = 30;
/** Good tokens and when they end, so that not every request costs a signature check. */
const known = new Map();

const bytes = (base64url) =>
  Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

/** Reads the public keys an edge accepts: HLS_EDGE_KEYS, separated by spaces. */
export const importKeys = (text) =>
  Promise.all(
    text
      .split(/\s+/)
      .filter(Boolean)
      .map((key) => crypto.subtle.importKey("raw", bytes(key), "Ed25519", false, ["verify"])),
  );

async function good(keys, token, broadcast, nowS) {
  const [, expires, signature] = /^([1-9][0-9]{0,15})\.([A-Za-z0-9_-]{86})$/.exec(token) ?? [];
  if (!expires || Number(expires) - MARGIN_S <= nowS) return false;
  const name = `${token}/${broadcast}`;
  if (known.has(name)) return true;
  const message = new TextEncoder().encode(`zaal-hls-1\n${broadcast}\n${expires}`);
  for (const key of keys) {
    if (await crypto.subtle.verify("Ed25519", key, bytes(signature), message)) {
      if (known.size >= 10_000) known.clear();
      known.set(name, true);
      return true;
    }
  }
  return false;
}

/**
 * Before the cache: the request without its token, which moves to a header, or a refusal.
 * A viewer asks for /<token>/<broadcast>/<file>.
 */
export async function admit(request, keys, nowMs = Date.now()) {
  const url = new URL(request.url);
  const [, token, broadcast, ...file] = url.pathname.split("/");
  if (!file.length || !(await good(keys, token, broadcast, nowMs / 1000))) {
    return new Response("not a token for this broadcast\n", {
      status: 403,
      headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
    });
  }
  url.pathname = `/${broadcast}/${file.join("/")}`;
  const headers = new Headers(request.headers);
  headers.set(HEADER, token);
  return new Request(url, { method: request.method, headers });
}

/** After a miss: the request as the origin wants it, under `folder`, such as "/hls". */
export function forOrigin(request, folder = "") {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  url.pathname = `${folder}/${headers.get(HEADER)}${url.pathname}`;
  headers.delete(HEADER);
  return new Request(url, { method: request.method, headers });
}
