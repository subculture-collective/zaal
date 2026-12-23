// Relay tokens from the control plane's session endpoint (control/session).
import type { RelayAsk, RelayGrant } from "../player/index.ts";

/** The session endpoint's reply. */
export interface SessionReply {
  broadcast: string;
  relay_url: string;
  /**
   * Lets the viewer subscribe to this broadcast only. Empty when `relay_url` is another
   * vendor's relay, which already carries that vendor's token.
   */
  token: string;
  expires_at: string;
  /** Seconds until the token expires. */
  expires_in: number;
  /** The LL-HLS playlist for the fallback tier, once the packager serves one. */
  hls_url?: string;
  /** Seconds until `hls_url` stops working. Absent: it does not. */
  hls_expires_in?: number;
  /** The relay's ID, when the control plane has several to choose from. */
  relay?: string;
  /** The ID of the CDN in `hls_url`, when the control plane has CDNs to choose from. */
  cdn?: string;
  /** Every relay is full: play `hls_url`, and ask again after this many seconds. */
  moq_retry_in?: number;
}

/**
 * The relay URL with the token, if it needs one, as its `jwt` parameter, how long the token
 * lasts, and the LL-HLS playlist if there is one, with how long its URL works.
 */
export function grantFrom(reply: SessionReply): RelayGrant {
  const url = new URL(reply.relay_url);
  if (reply.token) url.searchParams.set("jwt", reply.token);
  const grant: RelayGrant = { url: url.href, ttlMs: reply.expires_in * 1000 };
  if (reply.hls_url) grant.hlsUrl = reply.hls_url;
  if (reply.hls_expires_in) grant.hlsTtlMs = reply.hls_expires_in * 1000;
  if (reply.relay) grant.relay = reply.relay;
  if (reply.cdn) grant.cdn = reply.cdn;
  if (reply.moq_retry_in) grant.moqRetryMs = reply.moq_retry_in * 1000;
  return grant;
}

/** A `session` option for createPlayer that asks `endpoint` for a token for `broadcast`. */
export function relaySession(
  endpoint: string,
  broadcast: string,
): (ask?: RelayAsk) => Promise<RelayGrant> {
  return async ({ relay, slow, failed = [], cdn, failedCdns = [], hlsOnly } = {}) => {
    const query = new URLSearchParams({ broadcast });
    if (relay) query.set("relay", relay);
    if (slow) query.set("slow", "1");
    for (const id of failed) query.append("failed", id);
    if (cdn) query.set("cdn", cdn);
    for (const id of failedCdns) query.append("failed_cdn", id);
    if (hlsOnly) query.set("hls_only", "1");
    const response = await fetch(`${endpoint}?${query}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`session endpoint answered ${response.status}`);
    return grantFrom((await response.json()) as SessionReply);
  };
}
