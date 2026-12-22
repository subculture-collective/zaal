// What a streamer chose for on-stream alerts: GET and PUT /api/channel/alerts.

export const alertKinds = ["follow", "raid", "redemption", "clip", "poll", "goal"] as const;
export type AlertKind = (typeof alertKinds)[number];

export interface AlertSetting {
  enabled: boolean;
  seconds: number;
  /** Text with {name} and {amount}. Empty means the built-in wording. */
  message: string;
  /** Uploaded files (control/channel/alertmedia.go), or empty. */
  image: string;
  sound: string;
  /** The sound's, 0 to 100. */
  volume: number;
  /** Where the files are. The server's: a save ignores them. */
  image_url?: string;
  sound_url?: string;
}
export type AlertSettings = Record<AlertKind, AlertSetting>;

// The same as defaultAlerts in control/channel/alerts.go. The demo page and a source that could
// not read its settings use these.
// A new object for each type: a shared one would change together with its copies.
const setting = (enabled: boolean): AlertSetting => ({
  enabled,
  seconds: 6,
  message: "",
  image: "",
  sound: "",
  volume: 100,
});
export const defaultAlerts: AlertSettings = {
  follow: setting(true),
  raid: setting(true),
  redemption: setting(true),
  clip: setting(true),
  poll: setting(false),
  goal: setting(false),
};

/** The largest files the server takes, to say so before an upload it would refuse. */
export const alertFileLimits = { image: 2 << 20, sound: 1 << 20 } as const;

export function alertFileProblem(slot: "image" | "sound", file: { size: number }) {
  if (file.size === 0) return `${slot}: choose a file`;
  if (file.size > alertFileLimits[slot])
    return `${slot}: at most ${alertFileLimits[slot] >> 20} MB`;
  return undefined;
}

export function fillAlert(message: string, name: string, amount: string) {
  // One pass, so a placeholder inside a name stays as written.
  return message.replace(/\{(name|amount)\}/g, (_, key) => (key === "name" ? name : amount));
}
