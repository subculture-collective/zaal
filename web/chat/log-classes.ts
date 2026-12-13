// The classes the viewer's display settings give a log, and the preview in the settings menu,
// which look the same. web/src/styles/chat.css styles them. No DOM, so it runs under
// `node --test`.
import type { ChatSettings } from "./settings.ts";

export function logClasses(settings: ChatSettings): string {
  return [
    `size-${settings.textSize}`,
    settings.timestamps ? "" : "no-time",
    settings.badges ? "" : "no-badges",
    settings.compact ? "compact" : "",
    settings.striped ? "striped" : "",
    settings.colors ? "" : "plain-names",
  ]
    .filter(Boolean)
    .join(" ");
}
