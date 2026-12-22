// The desk's roles table: who holds which role in the channel. No framework here, so node:test
// covers it.

export type Role = "moderator" | "vip" | "helper";

export const roleNames: Record<Role, string> = {
  moderator: "Moderator",
  vip: "VIP",
  helper: "Deck helper",
};

export const powers = {
  can_triage: "Review submissions",
  can_set_now_playing: "Set now playing",
  can_curate: "Organize the deck",
};
export type Power = keyof typeof powers;

/** One role one account holds, as GET /api/me/roles lists it. */
export type Grant = Record<Power, boolean> & {
  name: string;
  role: Role;
  /** Null for a role given before the date was recorded. */
  changed_at: string | null;
};

export interface Person {
  name: string;
  grants: Grant[];
  /** The latest of the grants' dates, or null if none was recorded. */
  changed_at: string | null;
}

/** One row per account, in the server's order, of those who hold `filter` if one is given. */
export function people(grants: readonly Grant[], filter?: Role): Person[] {
  const rows = new Map<string, Person>();
  for (const grant of grants) {
    const row = rows.get(grant.name) ?? { name: grant.name, grants: [], changed_at: null };
    row.grants.push(grant);
    if (grant.changed_at && (!row.changed_at || grant.changed_at > row.changed_at))
      row.changed_at = grant.changed_at;
    rows.set(grant.name, row);
  }
  return [...rows.values()].filter((row) => !filter || row.grants.some((g) => g.role === filter));
}
