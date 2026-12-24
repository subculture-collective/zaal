// What the desk's search field finds (components/DeskSearch.tsx): every section of the registry
// (sections.ts), and the settings inside them with the other words people use for each. All of it
// is here, so a search asks no server. No framework here, so node:test covers it.
//
// A setting names its control by the words on screen: the start of a label, a group's legend, a
// card's heading, a disclosure's summary or a button. When you add a setting to the desk, add it
// here too; e2e-light/desk-search.spec.ts opens every entry and fails on one that finds nothing.

import { type DeskSection, deskSections, type Section } from "./sections.ts";

export interface Setting {
  section: DeskSection;
  label: string;
  /** Other words that should find it. */
  keywords?: string;
  /** The words on the control, when they are not the label. */
  control?: string;
  /** What to focus when the control is not on screen, such as a form that is not open now. */
  otherwise?: string;
  /** It stands in the desk's strip above the sections, not in the section. */
  above?: true;
}

export const settings: readonly Setting[] = [
  {
    section: "live",
    label: "Go live from this browser",
    keywords: "start stream camera webcam microphone",
    otherwise: "Stop streaming",
    above: true,
  },
  {
    section: "live",
    label: "Layout",
    keywords: "arrange panels presets essentials moderation wide resize reorder",
  },
  { section: "live", label: "Quick actions", keywords: "shortcuts buttons edit" },
  { section: "live", label: "Stream title", keywords: "name rename" },
  { section: "live", label: "Category", keywords: "game" },
  { section: "live", label: "Tags" },
  { section: "live", label: "Language" },
  { section: "live", label: "Mature content", keywords: "adults 18 age", control: "Mature" },
  { section: "live", label: "Markers", keywords: "chapter bookmark", control: "Description" },
  { section: "live", label: "Presentation scene", keywords: "switch starting soon brb" },
  { section: "live", label: "Mix layer", keywords: "show hide" },
  { section: "live", label: "Upload image or video", keywords: "media file" },
  { section: "live", label: "Channel media", keywords: "play sound clip emote" },
  { section: "live", label: "Automatic mix rules", keywords: "when then trigger" },
  { section: "live", label: "Stage mix", keywords: "layers alerts ticker nameplates scenes" },
  { section: "live", label: "Local OBS", keywords: "studio launcher" },
  { section: "live", label: "Activity", keywords: "recent events alerts log filter pop out" },
  { section: "live", label: "Filter events", keywords: "activity kinds show hide" },
  {
    section: "followers",
    label: "Find a follower",
    keywords: "follow list search who follows",
    control: "Name",
  },
  { section: "polls", label: "Poll", keywords: "vote question", control: "Poll question" },
  {
    section: "polls",
    label: "Prediction",
    keywords: "bet stake outcomes",
    control: "Prediction question",
    otherwise: "Predictions",
  },
  {
    section: "polls",
    label: "Giveaway",
    keywords: "draw prize winner raffle",
    control: "Prize description",
    otherwise: "Giveaways",
  },
  { section: "points", label: "Add a reward", keywords: "redeem cost", control: "Reward title" },
  { section: "points", label: "Redemption queue", keywords: "redeem pending rewards" },
  { section: "points", label: "Viewer balances", keywords: "grant remove", control: "Viewer name" },
  { section: "points", label: "Point bonuses", keywords: "earn", control: "Channel points" },
  {
    section: "raids",
    label: "Raid another channel",
    keywords: "send host",
    control: "Raid target",
  },
  { section: "raids", label: "Raid history filter", keywords: "previous raids" },
  { section: "raids", label: "Raid log" },
  { section: "raids", label: "Log-only matches", keywords: "screening caught automod" },
  { section: "deck", label: "Approved links" },
  { section: "deck", label: "Viewer questions", keywords: "ask answer" },
  { section: "deck", label: "Link shelves", keywords: "collections", control: "New shelf name" },
  { section: "deck", label: "Team availability", keywords: "who is here" },
  { section: "deck", label: "Submission command", keywords: "!link deck settings" },
  { section: "deck", label: "AI summaries", keywords: "summarise links" },
  { section: "deck", label: "Quick add", keywords: "bookmarklet token" },
  { section: "clips", label: "Clip approval", keywords: "automatic manual open room" },
  { section: "channel", label: "Stream key", keywords: "srt rtmp obs replace secret" },
  { section: "channel", label: "Streaming software", keywords: "ingest server address obs" },
  {
    section: "channel",
    label: "Stream and channel",
    keywords: "title category tags language mature",
  },
  { section: "channel", label: "Avatar", keywords: "picture photo image" },
  { section: "channel", label: "Banner", keywords: "picture header image" },
  { section: "channel", label: "Accent colour", keywords: "color theme" },
  { section: "channel", label: "About", keywords: "bio description" },
  { section: "channel", label: "Chat rules", keywords: "welcome" },
  { section: "channel", label: "Links", keywords: "social website" },
  { section: "channel", label: "Panels", keywords: "image text below player" },
  { section: "channel", label: "Featured", keywords: "channel home playlist clip recording" },
  { section: "channel", label: "Suggested channels", keywords: "channel home recommend" },
  { section: "channel", label: "Who can clip", keywords: "clips followers allow turn off" },
  { section: "chat", label: "Command prefix" },
  { section: "chat", label: "Command replies", keywords: "bot custom commands" },
  { section: "chat", label: "Clip room command" },
  { section: "chat", label: "Emotes", keywords: "emoji upload", control: "Emotes" },
  { section: "chat", label: "Private channel groups", keywords: "bans share safety" },
  {
    section: "roles",
    label: "Moderators",
    keywords: "mods chat moderators add roles",
    control: "Roles",
  },
  { section: "roles", label: "VIPs", keywords: "vip trusted viewers roles", control: "Roles" },
  {
    section: "roles",
    label: "Deck helpers",
    keywords: "permissions team helpers roles",
    control: "Roles",
  },
  {
    section: "activity-log",
    label: "Activity log filter",
    keywords: "audit history changes who changed title roles",
    control: "Show",
  },
  {
    section: "activity-log",
    label: "Moderation figures",
    keywords: "bans time-outs warnings deleted per moderator stream statistics",
    control: "Figures for",
  },
  { section: "review", label: "Held for review", keywords: "queue approve messages" },
  { section: "review", label: "Time-out length", keywords: "timeout duration" },
  { section: "review", label: "Moderator actions", keywords: "history bans", control: "Show" },
  { section: "review", label: "Appeal inbox", keywords: "unban ban appeals" },
  {
    section: "mod-settings",
    label: "Moderation presets",
    keywords: "relaxed strict default reset",
    control: "Presets",
  },
  { section: "mod-settings", label: "Followers-only", keywords: "follow age mode" },
  {
    section: "mod-settings",
    label: "Confirmed email",
    keywords: "verified require account age",
    control: "Who must have a confirmed email",
  },
  {
    section: "mod-settings",
    label: "Slow mode",
    keywords: "rate limit seconds",
    control: "Slow mode, seconds",
  },
  { section: "mod-settings", label: "Emote-only chat", keywords: "emotes mode" },
  { section: "mod-settings", label: "Hold links for review", keywords: "url spam" },
  {
    section: "mod-settings",
    label: "Blocked words list",
    keywords: "banned phrases filter automod",
    control: "Words or phrases",
  },
  { section: "mod-settings", label: "Blocked terms", keywords: "screening rules action automod" },
  { section: "mod-settings", label: "Permitted terms", keywords: "allow exceptions" },
  { section: "mod-settings", label: "Link rule", keywords: "url screening", control: "Links" },
  { section: "mod-settings", label: "Capitals", keywords: "caps shouting" },
  { section: "mod-settings", label: "Spam limits", keywords: "rate repeats mentions flood" },
  {
    section: "mod-settings",
    label: "Raid mode",
    keywords: "automatic protection hate raid attack",
    control: "New chatters per minute",
  },
  { section: "mod-settings", label: "Chat delay", keywords: "slow down broadcast" },
  { section: "mod-settings", label: "Accept raids from", keywords: "raid settings incoming" },
  { section: "mod-settings", label: "Test a message", keywords: "screening try" },
  { section: "overlays", label: "OBS sources", keywords: "browser source url pairing code" },
  {
    section: "overlays",
    label: "Chat overlay",
    keywords: "obs browser source",
    control: "Chat address",
  },
  {
    section: "overlays",
    label: "Alerts source",
    keywords: "obs browser",
    control: "Alerts address",
  },
  {
    section: "overlays",
    label: "Goals overlay",
    keywords: "obs browser",
    control: "Goals address",
  },
  { section: "overlays", label: "Poll overlay", keywords: "obs browser", control: "Poll address" },
  {
    section: "overlays",
    label: "Prediction overlay",
    keywords: "obs browser",
    control: "Prediction address",
  },
  {
    section: "overlays",
    label: "Presentation source",
    keywords: "obs browser",
    control: "Presentation address",
  },
  {
    section: "overlays",
    label: "Clip room overlay",
    keywords: "obs browser",
    control: "Clip room address",
  },
  { section: "overlays", label: "Test alert", keywords: "alerts follow", control: "Alert type" },
  {
    section: "overlays",
    label: "Deck overlay",
    keywords: "obs browser source",
    control: "Link deck address",
  },
  {
    section: "overlays",
    label: "Alert settings",
    keywords: "message template duration image sound volume variants random",
  },
  { section: "overlays", label: "Goal", keywords: "follower target", control: "Goal type" },
  { section: "overlays", label: "Ticker items", keywords: "scrolling text" },
  { section: "overlays", label: "Presentation", keywords: "screen countdown starting soon" },
  {
    section: "trends",
    label: "Trends range and download",
    keywords: "export csv spreadsheet stats",
    control: "Range",
  },
  {
    section: "summary",
    label: "Broadcast summaries",
    keywords: "stats history export csv download",
  },
  { section: "summary", label: "Playback for your viewers", keywords: "quality buffering latency" },
  { section: "summary", label: "Where viewers came from", keywords: "sources referrers traffic" },
  {
    section: "recordings",
    label: "Manage recordings",
    keywords: "vod download save file delete rename publish",
    control: "Recordings",
  },
  {
    section: "recordings",
    label: "How long past broadcasts are kept",
    keywords: "retention auto delete expire",
    control: "Keep past broadcasts",
  },
  {
    section: "recordings",
    label: "Emails before recordings are deleted",
    keywords: "warning reminder notification expire retention",
    control: "Email me before recordings are deleted",
  },
  {
    section: "recordings",
    label: "Recordings on YouTube",
    keywords: "link channel upload automatic export archive",
    // Where the server has no YouTube.
    otherwise: "Recordings",
  },
  {
    section: "recordings",
    label: "Highlights",
    keywords: "vod moments remove past broadcast",
    control: "Highlights",
  },
];

export interface Result {
  key: string;
  label: string;
  /** The section the result opens. */
  section: Section<DeskSection>;
  /** The words of the control to focus, best first; none for a whole section. */
  controls: readonly string[];
  /** Set for a control in the strip above the sections. */
  above?: true;
}

const found = (text: string, words: string[]) => {
  const all = text.toLowerCase();
  return words.every((word) => all.includes(word));
};

/**
 * The settings and then the sections that hold every word of the query: first those whose name
 * starts with it, then those whose name holds it.
 */
export function searchDesk(query: string): Result[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const section = (id: DeskSection) => deskSections.find((s) => s.id === id) ?? deskSections[0];
  const matches = [
    ...settings
      .filter((s) => found(`${s.label} ${s.keywords ?? ""}`, words))
      .map((s) => ({
        key: `${s.section}:${s.label}`,
        label: s.label,
        section: section(s.section),
        controls: [s.control ?? s.label, ...(s.otherwise ? [s.otherwise] : [])],
        above: s.above,
      })),
    ...deskSections
      .filter((s) => found(`${s.label} ${s.group} ${s.about} ${s.aliases?.join(" ") ?? ""}`, words))
      .map((s) => ({ key: s.id, label: s.label, section: s, controls: [] })),
  ];
  const rank = ({ label }: Result) =>
    label.toLowerCase().startsWith(words.join(" ")) ? 0 : found(label, words) ? 1 : 2;
  return matches.sort((a, b) => rank(a) - rank(b));
}
