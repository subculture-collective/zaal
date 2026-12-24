// The sections of the account page and the producer desk: what the sidebar lists, in which
// groups, and how the address fragment names them. No framework here, so node:test covers it.
//
// The desk is the one dashboard for running a channel. To add a page to it, add an entry to
// deskSections in the group it belongs to, then give ProducerDesk.tsx a panel with the same id;
// TypeScript refuses the desk until every section has its panel. The groups show in the order
// they first appear here.

export interface Section<Id extends string = string> {
  id: Id;
  label: string;
  group: string;
  /** One line under the section's heading. */
  about: string;
  /** Other fragments that open this section, such as a panel inside it. */
  aliases?: readonly string[];
  /**
   * A page with a route of its own, such as the moderation console. The sidebar links to it
   * there, and it has no panel here.
   */
  href?: string;
}

export type AccountSection = "profile" | "security" | "preferences";

/** The account page: the same for everyone, since running a channel happens on the desk. */
export const accountSections: Section<AccountSection>[] = [
  { id: "profile", label: "Profile", group: "Personal", about: "The name other people see." },
  {
    id: "security",
    label: "Security",
    group: "Personal",
    about: "How you sign in, and where you are signed in now.",
  },
  {
    id: "preferences",
    label: "Preferences",
    group: "Personal",
    about: "How Zaal looks and plays for you.",
  },
];

/** Whether the role owns a channel, and so has its settings and a producer desk. */
export function ownsChannel(role: string): boolean {
  return role === "streamer" || role === "admin";
}

export type DeskSection =
  | "live"
  | "stage"
  | "followers"
  | "polls"
  | "points"
  | "raids"
  | "deck"
  | "clips"
  | "clip-table"
  | "mod-settings"
  | "review"
  | "moderation"
  | "activity-log"
  | "roles"
  | "channel"
  | "chat"
  | "overlays"
  | "trends"
  | "summary"
  | "recordings";

/** The desk sections that link to a page of their own instead of opening a panel. */
export type DeskLink = "stage" | "moderation";

export const deskSections: Section<DeskSection>[] = [
  {
    id: "live",
    label: "Live controls",
    group: "Stream",
    about: "Change the stream details and the mix while you are on air.",
  },
  {
    id: "stage",
    label: "Stage",
    group: "Stream",
    about: "Join your own Stage room and make invite links for guests.",
    href: "/stage.html",
  },
  {
    id: "followers",
    label: "Followers",
    group: "Audience",
    about: "Who follows your channel, and since when.",
  },
  {
    id: "polls",
    label: "Polls and giveaways",
    group: "Audience",
    about: "Ask chat a question, take predictions or draw a winner.",
  },
  {
    id: "points",
    label: "Channel points",
    group: "Audience",
    about: "What viewers can redeem, their balances, and how they earn points.",
  },
  {
    id: "raids",
    label: "Raids and screening",
    group: "Audience",
    about: "Send your viewers to another channel, and check what screening caught.",
  },
  {
    id: "deck",
    label: "Link deck",
    group: "Content",
    about: "Links approved for the show, who can send them, and the team working on them.",
    aliases: ["shelves"],
  },
  {
    id: "clips",
    label: "Clip room",
    group: "Content",
    about: "Review the clips viewers send, then play them on stream.",
  },
  {
    id: "clip-table",
    label: "Clips",
    group: "Content",
    about: "The clips made on your channel and the ones you made.",
  },
  {
    id: "mod-settings",
    label: "Moderation settings",
    group: "Moderation",
    about: "Who can chat, what gets filtered and how the channel is protected.",
    aliases: ["screening", "raid-mode"],
  },
  {
    id: "review",
    label: "Review and appeals",
    group: "Moderation",
    about: "Messages held for review, what moderators did and ban appeals.",
  },
  {
    id: "moderation",
    label: "Moderation console",
    group: "Moderation",
    about: "Messages as they arrive, bans and reports for your chat.",
    href: "/moderate",
  },
  {
    id: "activity-log",
    label: "Activity log",
    group: "Moderation",
    about: "What you, your moderators and your helpers changed.",
  },
  {
    id: "roles",
    label: "Roles",
    group: "Moderation",
    about: "Your moderators, VIPs and deck helpers.",
  },
  {
    id: "channel",
    label: "Channel",
    group: "Settings",
    about: "Your stream key, and what viewers see on your channel.",
  },
  {
    id: "chat",
    label: "Chat",
    group: "Settings",
    about: "Commands and emotes for your chat.",
  },
  {
    id: "overlays",
    label: "Overlays and goals",
    group: "Output",
    about: "Add these pages to OBS as browser sources.",
  },
  {
    id: "trends",
    label: "Trends",
    group: "Output",
    about: "How your channel changed over days, weeks and months.",
  },
  {
    id: "summary",
    label: "Past broadcasts",
    group: "Output",
    about: "Viewers, chat and playback quality for finished broadcasts.",
  },
  {
    id: "recordings",
    label: "Recordings",
    group: "Output",
    about: "Download, rename, hide or delete the recordings of your streams.",
  },
];

// These sections were on the account page until the desk took them. Old links keep working.
const movedToDesk = new Set(["channel", "chat", "points", "deck"]);

/** Where an account page fragment now lives on the desk, if it moved there. */
export function deskAddress(hash: string): string | undefined {
  const name = hash.startsWith("#") ? hash.slice(1) : hash;
  return movedToDesk.has(name) ? `/desk#${name}` : undefined;
}

/** The section a fragment names among the ones shown; anything else is the first. */
export function sectionFromHash<Id extends string>(
  hash: string,
  sections: readonly Section<Id>[],
): Id {
  const name = hash.startsWith("#") ? hash.slice(1) : hash;
  const pages = sections.filter((s) => !s.href);
  return (pages.find((s) => s.id === name || s.aliases?.includes(name)) ?? pages[0]).id;
}
