// What a streamer chose for on-stream alerts: GET and PUT /api/channel/alerts.

export const alertKinds = ["follow", "raid", "redemption", "clip", "poll", "goal"] as const;
export type AlertKind = (typeof alertKinds)[number];

export interface AlertSetting {
  enabled: boolean;
  seconds: number;
  /** Text with {name} and {amount}. Empty means the built-in wording. */
  message: string;
}
export type AlertSettings = Record<AlertKind, AlertSetting>;

// The same as defaultAlerts in control/channel/alerts.go. The demo page and a source that could
// not read its settings use these.
export const defaultAlerts: AlertSettings = {
  follow: { enabled: true, seconds: 6, message: "" },
  raid: { enabled: true, seconds: 6, message: "" },
  redemption: { enabled: true, seconds: 6, message: "" },
  clip: { enabled: true, seconds: 6, message: "" },
  poll: { enabled: false, seconds: 6, message: "" },
  goal: { enabled: false, seconds: 6, message: "" },
};

export function fillAlert(message: string, name: string, amount: string) {
  // One pass, so a placeholder inside a name stays as written.
  return message.replace(/\{(name|amount)\}/g, (_, key) => (key === "name" ? name : amount));
}
