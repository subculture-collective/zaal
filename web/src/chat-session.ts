// How the chat page connects: with a token for the signed-in account, or, without one, as a guest
// who can only read. See deploy/chat/README.md.
import { Centrifuge, UnauthorizedError } from "centrifuge";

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

export async function openSession(gatewayUrl: string): Promise<Session> {
  const first = await requestToken().catch(() => null);
  // Signed out, or the control plane is not running.
  if (!first?.ok) return guestSession(gatewayUrl);
  const { token, name } = await first.json();
  const client = new Centrifuge(gatewayUrl, {
    ...spread,
    token,
    // Runs shortly before each token expires.
    getToken: async () => {
      const response = await requestToken();
      if (response.status === 401) throw new UnauthorizedError("signed out");
      if (!response.ok) throw new Error(`chat token: ${response.status}`);
      return (await response.json()).token;
    },
  });
  return { client, name };
}

/** The signed-in account's name, for pages that read chat as a guest; null for a guest. */
export async function viewerName(): Promise<string | null> {
  const response = await requestToken().catch(() => null);
  return response?.ok ? (await response.json()).name : null;
}
