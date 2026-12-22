// One alert on screen: its card, style, animations and sound. The browser source (alerts.ts)
// shows these, live and in the desk's preview.

import { type AlertLook, type AlertStyle, defaultStyle } from "./alert-settings.ts";

/** What the desk's editor calls in the framed source: show a still alert, or play it once. */
export type PreviewAlert = (label: string, look: AlertLook, play: boolean) => void;
declare global {
  interface Window {
    zaalAlertPreview?: PreviewAlert;
  }
}

/** The colours of a style that names none, as in styles/alerts.css. */
export const sourceColours = { color: "#ffffff", accent: "#8ce6c0", background: "#161523" };

const fonts = {
  gabarito: '"Gabarito", system-ui, sans-serif',
  mono: '"Sometype Mono", ui-monospace, monospace',
  serif: "Georgia, serif",
};

/** Only what a style changes, so the rest stays the stylesheet's. */
export function cardStyle(style: AlertStyle = defaultStyle) {
  const css: Partial<
    Record<
      | "fontFamily"
      | "fontSize"
      | "color"
      | "borderInlineStartColor"
      | "background"
      | "padding"
      | "borderRadius",
      string
    >
  > = {};
  if (style.font) css.fontFamily = fonts[style.font];
  if (style.size) css.fontSize = `${style.size}px`;
  if (style.color) css.color = style.color;
  if (style.accent) css.borderInlineStartColor = style.accent;
  if (style.background || style.opacity !== defaultStyle.opacity) {
    // rgba(), which every OBS browser knows.
    const hex = style.background || sourceColours.background;
    const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    css.background = `rgba(${channels.join(", ")}, ${style.opacity / 100})`;
  }
  if (style.padding !== null) css.padding = `${style.padding}px`;
  if (style.radius !== defaultStyle.radius) css.borderRadius = `${style.radius}px`;
  return css;
}

export function alertCard(label: string, look: AlertLook) {
  const card = document.createElement("div");
  Object.assign(card.style, cardStyle(look.style));
  if (look.image_url) {
    const image = document.createElement("img");
    image.alt = "";
    // A file removed since the settings were read leaves the words.
    image.onerror = () => image.remove();
    image.src = look.image_url;
    card.append(image);
  }
  card.append(label);
  return card;
}

// Where an arriving alert starts and a leaving one ends.
const away = {
  fade: { opacity: 0 },
  "slide-up": { opacity: 0, transform: "translateY(2em)" },
  "slide-down": { opacity: 0, transform: "translateY(-2em)" },
  pop: { opacity: 0, transform: "scale(0.6)" },
};
const here = { opacity: 1, transform: "none" };
const animationMs = 400;

/**
 * Adds an alert to root and takes it away after its seconds, then calls done. The returned
 * function takes it away at once, without calling done.
 */
export function playAlert(root: HTMLElement, label: string, look: AlertLook, done: () => void) {
  const card = alertCard(label, look);
  root.append(card);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const { in: arrive, out: leave } = look.style ?? defaultStyle;
  if (arrive) card.animate([away[still ? "fade" : arrive], here], animationMs);
  const sound = look.sound_url ? new Audio(look.sound_url) : undefined;
  if (sound) {
    sound.volume = (look.volume ?? 100) / 100;
    // OBS plays without being asked. A browser tab may refuse until it has been clicked.
    sound.play().catch(() => {});
  }
  const end = () => {
    clearTimeout(leaving);
    clearTimeout(timer);
    sound?.pause();
    card.remove();
  };
  // The way out is the last part of the alert's seconds.
  const leaving = leave
    ? setTimeout(
        () =>
          card.animate([here, away[still ? "fade" : leave]], {
            duration: animationMs,
            fill: "forwards",
          }),
        look.seconds * 1000 - animationMs,
      )
    : undefined;
  const timer = setTimeout(() => {
    end();
    done();
  }, look.seconds * 1000);
  return end;
}
