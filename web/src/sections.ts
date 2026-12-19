// The sections of the account page and the producer desk: what the sidebar lists, in which
// groups, and how the address fragment names them. No framework here, so node:test covers it.

export interface Section<Id extends string = string> {
  id: Id;
  label: string;
  group: string;
  /** One line under the section's heading. */
  about: string;
  /** Other fragments that open this section, such as a panel inside it. */
  aliases?: readonly string[];
}

export type AccountSection =
  | "profile"
  | "security"
  | "preferences"
  | "channel"
  | "chat"
  | "points"
  | "deck";

const viewerSections: Section<AccountSection>[] = [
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

const ownerSections: Section<AccountSection>[] = [
  {
    id: "channel",
    label: "Channel",
    group: "Streaming",
    about: "Your stream key, and what viewers see on your channel.",
  },
  {
    id: "chat",
    label: "Chat",
    group: "Streaming",
    about: "Moderators, commands and emotes for your chat.",
  },
  {
    id: "points",
    label: "Channel points",
    group: "Streaming",
    about: "How viewers earn points on your channel.",
  },
  {
    id: "deck",
    label: "Link deck",
    group: "Streaming",
    about: "Who can send links, and who helps you run the deck.",
  },
];

/** Whether the role owns a channel, and so has its settings and a producer desk. */
export function ownsChannel(role: string): boolean {
  return role === "streamer" || role === "admin";
}

/** The sections a signed-in account sees on the account page, in order. */
export function accountSections(role: string): Section<AccountSection>[] {
  return ownsChannel(role) ? [...viewerSections, ...ownerSections] : viewerSections;
}

export type DeskSection =
  | "live"
  | "deck"
  | "clips"
  | "polls"
  | "points"
  | "raids"
  | "overlays"
  | "summary";

export const deskSections: Section<DeskSection>[] = [
  {
    id: "live",
    label: "Live controls",
    group: "Show",
    about: "Change the stream details and the mix while you are on air.",
  },
  {
    id: "deck",
    label: "Link deck",
    group: "Show",
    about: "Links approved for the show, and the team working on them.",
    aliases: ["shelves"],
  },
  {
    id: "clips",
    label: "Clip room",
    group: "Show",
    about: "Review the clips viewers send, then play them on stream.",
  },
  {
    id: "polls",
    label: "Polls and giveaways",
    group: "Audience",
    about: "Ask chat a question, take predictions or draw a winner.",
  },
  {
    id: "points",
    label: "Points and rewards",
    group: "Audience",
    about: "Set what viewers can redeem, and correct their balances.",
  },
  {
    id: "raids",
    label: "Raids and screening",
    group: "Audience",
    about: "Send your viewers to another channel, and check what screening caught.",
  },
  {
    id: "overlays",
    label: "Overlays and goals",
    group: "Output",
    about: "Add these pages to OBS as browser sources.",
  },
  {
    id: "summary",
    label: "Past broadcasts",
    group: "Output",
    about: "Viewers, chat and playback quality for finished broadcasts.",
  },
];

/** The section a fragment names among the ones shown; anything else is the first. */
export function sectionFromHash<Id extends string>(
  hash: string,
  sections: readonly Section<Id>[],
): Id {
  const name = hash.startsWith("#") ? hash.slice(1) : hash;
  return (sections.find((s) => s.id === name || s.aliases?.includes(name)) ?? sections[0]).id;
}
