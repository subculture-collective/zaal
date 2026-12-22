import { Centrifuge, UnauthorizedError } from "centrifuge";

export interface EventGrant {
  token: string;
  channel: string;
  expires_at: string;
}

export interface ChannelEvent {
  id: string;
  at: number;
  type:
    | "follow"
    | "live"
    | "offline"
    | "title"
    | "category"
    | "clip"
    | "cliproom.changed"
    | "redemption"
    | "poll"
    | "goal.reached"
    | "raid.in"
    | "raid.out"
    | "deck.changed"
    | "deck.now_playing"
    | "mix.changed"
    | "alerts.changed"
    /** Only in the stored history: a viewer appealed a chat ban. */
    | "appeal"
    /** Made by the alerts source itself when a poll closes; never published. */
    | "poll.result";
  value?: string;
  /** Who and how many, for alert templates: set for raids and poll results. */
  name?: string;
  amount?: string;
  /** Sent by the streamer to try their alerts; not something that happened. */
  test?: boolean;
}

/** A raid travels as JSON: its sentence, and who and how many. Undefined when it cannot be read. */
export function readRaid(type: "raid.in" | "raid.out", value = "") {
  try {
    const raid = JSON.parse(value);
    const direction = type === "raid.in" ? `from ${raid.from}` : `to ${raid.to}`;
    return {
      value: `Raid ${direction} with ${raid.viewers} viewers`,
      name: String(type === "raid.in" ? raid.from : raid.to),
      amount: String(raid.viewers),
    };
  } catch {
    return undefined;
  }
}

export async function ownerGrant(): Promise<EventGrant> {
  const response = await fetch("/api/channel/events/token", { method: "POST" });
  if ([401, 403].includes(response.status)) throw new UnauthorizedError("channel access ended");
  if (!response.ok) throw new Error(`channel grant: ${response.status}`);
  return response.json();
}

// Keep this client across reconnects. A source can supply its own grant provider.
export async function channelEvents(
  url: string,
  receive: (event: ChannelEvent) => void,
  grant = ownerGrant,
) {
  const first = await grant();
  const client = new Centrifuge(url, {
    token: first.token,
    getToken: async () => {
      const next = await grant();
      if (next.channel !== first.channel) throw new UnauthorizedError("channel changed");
      return next.token;
    },
  });
  let latest = 0;
  client.on("publication", ({ channel, data }) => {
    if (
      channel !== first.channel ||
      !data ||
      !Number.isSafeInteger(data.at) ||
      data.at <= latest ||
      typeof data.id !== "string" ||
      !data.id ||
      ![
        "follow",
        "live",
        "offline",
        "title",
        "category",
        "clip",
        "cliproom.changed",
        "redemption",
        "poll",
        "goal.reached",
        "raid.in",
        "raid.out",
        "deck.changed",
        "deck.now_playing",
        "mix.changed",
        "alerts.changed",
      ].includes(data.type) ||
      (data.value !== undefined && typeof data.value !== "string")
    )
      return;
    latest = data.at;
    if (data.type === "raid.in" || data.type === "raid.out") {
      // Malformed announcements are ignored.
      const raid = readRaid(data.type, data.value);
      if (raid) receive({ ...data, ...raid });
      return;
    }
    receive(data);
  });
  return client;
}
