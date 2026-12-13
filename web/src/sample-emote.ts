// The emote in the settings menu's preview line. It is a small animated image of our own, so that
// the emote animation setting shows its effect whether or not the channel has an emote.
import type { Emote } from "./emotes.ts";

// The first frame, at rest, is the picture a still emote shows; the animation then lifts it.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
<style>.s{transform-origin:14px 14px;animation:hop .8s ease-in-out infinite alternate}
@keyframes hop{to{transform:translateY(-5px) rotate(20deg)}}</style>
<g class="s"><circle cx="14" cy="16" r="9" fill="#f5b50a"/><circle cx="10.5" cy="14" r="1.6" fill="#222"/>
<circle cx="17.5" cy="14" r="1.6" fill="#222"/><path d="M9.5 18.5q4.5 4 9 0" fill="none" stroke="#222" stroke-width="1.6" stroke-linecap="round"/></g></svg>`;

export const sampleEmote: Emote = {
  code: "Sparkle",
  url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
  width: 28,
  height: 28,
};
