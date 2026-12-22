// The channels the signed-in account helps run, as GET /api/me/roles lists them, and what that
// lets the desk show. No framework here, so node:test covers it.

import { type Grant, roleNames } from "./roles.ts";

export interface Helped {
  channel: string;
  roles: Omit<Grant, "name">[];
}

/** A VIP runs nothing, so a channel where that is the only role has no desk to open. */
export function runs(helped: Helped): boolean {
  return helped.roles.some((grant) => grant.role !== "vip");
}

/** Where choosing the channel goes. */
export function helpedAddress(helped: Helped): string {
  const name = helped.channel.toLowerCase();
  return runs(helped) ? `/desk?channel=${name}` : `/@${name}`;
}

export function helpedLabel(helped: Helped): string {
  return `${helped.channel} · ${helped.roles.map((grant) => roleNames[grant.role]).join(", ")}`;
}

/**
 * Whether the helper view shows what only a moderator may run (markers, mix commands, points and
 * polls) as well as the link deck. Only a deck helper without the moderator role is kept to the
 * deck: the site's own moderators and admins may run any channel, and the server checks every
 * call whatever is shown.
 */
export function moderates(channels: readonly Helped[], channel: string, siteRole: string): boolean {
  if (siteRole === "moderator" || siteRole === "admin") return true;
  const roles = channels.find((c) => c.channel.toLowerCase() === channel)?.roles;
  return !roles || roles.some((grant) => grant.role === "moderator");
}
