// How the chat page connects: with a token for the signed-in account, or, without one, as a guest
// who can only read. See deploy/chat/README.md.
import { Centrifuge, State, UnauthorizedError } from "centrifuge";

// A gateway that goes away sends all its viewers to the others at once. The library would bring
// them back within half a second of each other; this spreads them, and their reads of the
// channel's history, over two.
const spread = { minReconnectDelay: 2000 };

/** How long to wait before asking the chat service again, after `failures` in a row. */
export function askAgainAfter(failures: number, random = Math.random): number {
  const longest = Math.min(20_000, 2000 * 2 ** failures);
  return longest / 2 + (random() * longest) / 2;
}

/** Asks controld for a chat token for the signed-in account. */
const requestToken = () => fetch("/api/chat/token");

export interface Session {
  client: Centrifuge;
  /** The account's name; null for a guest. */
  name: string | null;
}

/** A guest's session, which asks for no token and so sends no login. */
export function guestSession(gatewayUrl: string): Session {
  return { client: new Centrifuge(gatewayUrl, spread), name: null };
}

async function newToken(): Promise<string> {
  const response = await requestToken();
  if (response.status === 401) throw new UnauthorizedError("signed out");
  if (!response.ok) throw new Error(`chat token: ${response.status}`);
  return (await response.json()).token;
}

/**
 * Connects to the gateway at `gatewayUrl`. For a page that watches a channel's chat, `channel`
 * lets controld name gateways on other servers instead.
 */
export async function openSession(gatewayUrl: string, channel?: string): Promise<Session> {
  const [first, elsewhere] = await Promise.all([
    requestToken().catch(() => null),
    channel ? askGateways(channel).catch(() => null) : null,
  ]);
  const signedIn = first?.ok ? await first.json() : null;
  if (channel && elsewhere?.gateways.length && (!signedIn || elsewhere.token)) {
    const client = roamingClient(gatewayUrl, channel, elsewhere, Boolean(signedIn));
    return { client, name: signedIn?.name ?? null };
  }
  // Signed out, or the control plane is not running.
  if (!signedIn) return guestSession(gatewayUrl);
  // getToken runs shortly before each token expires.
  const options = { ...spread, token: signedIn.token, getToken: newToken };
  return { client: new Centrifuge(gatewayUrl, options), name: signedIn.name };
}

/** controld's answer about gateways on other servers: their addresses, in the order to try. */
interface Elsewhere {
  gateways: string[];
  /** A signed-in viewer's token for them; the gateway at home takes another. */
  token?: string;
}

async function askGateways(channel: string): Promise<Elsewhere> {
  const response = await fetch(`/api/chat/gateways?${new URLSearchParams({ channel })}`, {
    // Chat does not wait long for this: the gateway at home always works.
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`chat gateways: ${response.status}`);
  return response.json();
}

// A lost gateway's viewers are to be in chat again within 10 seconds, also when it vanished
// without a word. Its pings come every 3 seconds, so a page knows after 5, waits 1.5 to 3 and
// joins elsewhere (deploy/chat/README.md, "Gateways on other servers").
const roaming = { minReconnectDelay: 1500, maxServerPingDelay: 2000 };

// How often a page asks whether it should be elsewhere, on average.
const ASK_AGAIN_MS = 300_000;

/**
 * A client that starts at the first of the gateways on other servers and goes on to the next
 * when it loses one, at last to the gateway at home. Subscriptions carry over.
 */
function roamingClient(home: string, channel: string, first: Elsewhere, signedIn: boolean) {
  let route = [...first.gateways, home];
  let at = 0;
  const atHome = () => route[at] === home;

  // The library calls this with `new` for every attempt, and so gets the address of the moment.
  function socket() {
    return new WebSocket(route[at] as string);
  }
  const client = new Centrifuge(home, {
    ...roaming,
    websocket: socket,
    ...(signedIn && { token: first.token, getToken }),
  });

  /** Makes the next attempt go elsewhere. */
  function turnTo(places: string[], place: number, token = "") {
    const wasHome = atHome();
    route = places;
    at = place;
    // Without a token the client asks for one.
    if (signedIn && (token || wasHome !== atHome())) client.setToken(token);
  }
  const next = () => turnTo(route, (at + 1) % route.length);

  /** Follows controld's answer. True if the page has to connect elsewhere. */
  function follow(answer: Elsewhere): boolean {
    // Signed out, or a moderator now, who connects at home.
    const gateways = signedIn && !answer.token ? [] : answer.gateways;
    const here = route[at] as string;
    const stay = gateways.includes(here) || (atHome() && !gateways.length);
    const others = gateways.filter((url) => url !== here);
    turnTo(stay && !atHome() ? [here, ...others, home] : [...gateways, home], 0, answer.token);
    return !stay;
  }
  function move() {
    client.disconnect();
    client.connect();
  }

  async function getToken(): Promise<string> {
    if (atHome()) return newToken();
    const answer = await askGateways(channel);
    const elsewhere = follow(answer);
    if (elsewhere && client.state === State.Connected) {
      // This is the renewal of a token the page no longer needs.
      setTimeout(move);
      throw new Error("chat moved to another gateway");
    }
    return atHome() ? newToken() : (answer.token as string);
  }

  client.on("connecting", ({ code }) => {
    // 0 is a page that connects because it was told to.
    if (code !== 0) next();
  });
  client.on("error", ({ type, error }) => {
    // 109 is an expired token, which the gateway that said so takes a new one for.
    if (type === "transport" || (type === "connect" && error.code !== 109)) next();
  });
  client.on("disconnected", ({ code }) => {
    // The gateway refused for good, for example because it is full.
    if (code < 100 || atHome()) return;
    next();
    client.connect();
  });

  // Takes pages back to a gateway that recovered, and away from one that was taken off the list
  // but still talks to them.
  const left = () => client.state === State.Disconnected;
  const askLater = () => setTimeout(askAgain, ASK_AGAIN_MS * (0.8 + Math.random() * 0.4));
  async function askAgain() {
    if (left()) return;
    const answer = await askGateways(channel).catch(() => null);
    if (left()) return;
    if (answer && follow(answer)) move();
    askLater();
  }
  askLater();
  return client;
}

/** The signed-in account's name, for pages that read chat as a guest; null for a guest. */
export async function viewerName(): Promise<string | null> {
  const response = await requestToken().catch(() => null);
  return response?.ok ? (await response.json()).name : null;
}
