// The account page's tabs (#391): which exist for a viewer, how the address names them, and
// how the arrow keys move between them. No framework here, so node:test covers it.

export type AccountTab = "profile" | "security" | "preferences" | "channel";

export const tabLabels: Record<AccountTab, string> = {
  profile: "Profile",
  security: "Security",
  preferences: "Preferences",
  channel: "Channel",
};

/** The tabs a signed-in account sees, in order. Only streamers have a Channel tab. */
export function tabsFor(role: string): AccountTab[] {
  const tabs: AccountTab[] = ["profile", "security", "preferences"];
  if (role === "streamer" || role === "admin") tabs.push("channel");
  return tabs;
}

/** The address fragment that names a tab. */
export function hashOf(tab: AccountTab): string {
  return `#${tab}`;
}

/** The tab a fragment names among the ones the viewer has; anything else is the first. */
export function tabFromHash(hash: string, tabs: readonly AccountTab[]): AccountTab {
  const name = hash.startsWith("#") ? hash.slice(1) : hash;
  return tabs.find((tab) => tab === name) ?? tabs[0];
}

/** The tab an arrow, Home or End key moves to, wrapping at the ends; undefined for other keys. */
export function tabAfterKey(
  tabs: readonly AccountTab[],
  current: AccountTab,
  key: string,
): AccountTab | undefined {
  const at = tabs.indexOf(current);
  if (at < 0) return undefined;
  if (key === "ArrowRight") return tabs[(at + 1) % tabs.length];
  if (key === "ArrowLeft") return tabs[(at + tabs.length - 1) % tabs.length];
  if (key === "Home") return tabs[0];
  if (key === "End") return tabs[tabs.length - 1];
  return undefined;
}
