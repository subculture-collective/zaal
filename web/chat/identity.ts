// Who sent a message, as chatd stamps it: the name's colour and the role badges
// (control/chat/identity.go).

export type Badge = "bot" | "streamer" | "moderator" | "admin" | "vip";

export interface Identity {
  rule_id?: string;
  /** A colour's name; web/src/styles/zaal.css gives each theme its `--name-<color>`. */
  color: string;
  badges: readonly Badge[];
}

/** Each badge's accessible name and its icon, a path in a 16×16 box. */
export const BADGES: Record<Badge, { label: string; path: string }> = {
  bot: { label: "Bot", path: "M7 1h2v3h5v10H2V4h5zM5 7v3h2V7zm4 0v3h2V7z" },
  streamer: { label: "Streamer", path: "M2 4h8v8H2zM11 7l3-2v6l-3-2z" },
  moderator: { label: "Moderator", path: "M8 1l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V3z" },
  vip: { label: "VIP", path: "M8 1l6 7-6 7-6-7z" },
  admin: {
    label: "Admin",
    path: "M8 1l2 4.6 5 .5-3.8 3.3 1.1 4.9L8 11.8l-4.3 2.5 1.1-4.9L1 6.1l5-.5z",
  },
};
