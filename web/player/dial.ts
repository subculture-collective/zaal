// Why a MoQ connection is not on WebTransport. @moq/watch races WebTransport against WebSocket
// and says only which one won, so this watches the dials it makes. Nothing is dialed for it.

/**
 * What kept a view off a better transport:
 * - `no-webtransport`: the browser has no WebTransport the MoQ library uses. WebKit has none
 *   that counts, nor has Firefox before 153.
 * - `no-decoder`: the browser has no VideoDecoder, or can decode none of the MoQ renditions.
 * - `permission`: the browser denies this site the local network, where the relay is.
 * - `refused`: the browser reported that the WebTransport connection failed, as when the
 *   network rejects UDP or whatever answers does not speak WebTransport.
 * - `timeout`: it was still connecting when WebSocket connected or the player gave up, as when
 *   the network drops UDP; or MoQ was connected and showed no picture in time.
 * - `stalls`: the MoQ picture kept stalling.
 * - `error`: the MoQ session failed for good.
 * - `full`: every relay was full, so MoQ was not tried.
 */
export type TransportCause =
  | "no-webtransport"
  | "no-decoder"
  | "permission"
  | "refused"
  | "timeout"
  | "stalls"
  | "error"
  | "full";

type DialState = "pending" | "open" | "refused" | "timeout";

interface Dial {
  host: string;
  at: number;
  state: DialState;
}

// Chrome gives a silent handshake up after 5 s without a packet, and reports it like any
// other failure. A network that rejects UDP does so within a round trip or two.
const SILENT_MS = 4_000;
// A race makes at most two WebTransport dials, and a page seldom has more than two connections.
const KEPT = 8;

const dials: Dial[] = [];
let watched: unknown;

/** Watches every WebTransport the page opens from here on, by wrapping its constructor. */
export function watchDials(scope: { WebTransport?: typeof WebTransport } = globalThis): void {
  const Native = scope.WebTransport;
  if (typeof Native !== "function" || Native === watched) return;
  scope.WebTransport = class extends Native {
    readonly #dial: Dial;
    constructor(url: string | URL, options?: WebTransportOptions) {
      super(url, options);
      const dial: Dial = { host: new URL(url).host, at: Date.now(), state: "pending" };
      this.#dial = dial;
      dials.push(dial);
      if (dials.length > KEPT) dials.shift();
      this.ready.then(
        () => settle(dial, "open"),
        () => settle(dial, Date.now() - dial.at < SILENT_MS ? "refused" : "timeout"),
      );
    }
    // The library closes a dial that lost the race, which would then read as a failure.
    override close(info?: WebTransportCloseInfo): void {
      settle(this.#dial, "timeout");
      super.close(info);
    }
  };
  watched = scope.WebTransport;
}

function settle(dial: Dial, state: DialState): void {
  if (dial.state === "pending") dial.state = state;
}

/** Why no WebTransport dialed to `url` since `since` (Unix milliseconds) has carried a session. */
export function dialCause(url: string, since: number): "refused" | "timeout" {
  const { host } = new URL(url);
  // Two dials in one race share a fate; one that was refused says more than one cut short.
  const refused = dials.some((d) => d.host === host && d.at >= since && d.state === "refused");
  return refused ? "refused" : "timeout";
}

// Chrome asks before a page may reach the local network. It first had one permission for that,
// and now one each for the network and for the machine itself.
const PERMISSIONS = ["local-network-access", "local-network", "loopback-network"];
let permissions: PermissionStatus[] | undefined;

/** Starts reading the local network permission. A browser without it is never `denied`. */
export function watchPermission(): void {
  if (permissions) return;
  const found: PermissionStatus[] = [];
  permissions = found;
  for (const name of PERMISSIONS) {
    globalThis.navigator?.permissions
      ?.query({ name: name as PermissionName })
      .then((status) => found.push(status))
      .catch(() => {});
  }
}

/**
 * Whether the browser denies this site the local network. A page is asked only once it reaches
 * for an address there, so a viewer of a public relay is not denied.
 */
export function permissionDenied(): boolean {
  return permissions?.some(({ state }) => state === "denied") ?? false;
}
