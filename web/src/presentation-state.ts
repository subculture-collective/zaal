export const screens = { starting: "Starting Soon", brb: "Be Right Back", ending: "Ending" };
/** What a streamer switches between: the screens, and the live picture without one. */
export const scenes = {
  starting: screens.starting,
  live: "Live video",
  brb: screens.brb,
  ending: screens.ending,
};
export type Scene = keyof typeof scenes;
export interface Presentation {
  screen?: keyof typeof screens;
  title?: string;
  until?: string;
  next?: string;
  link?: string;
}
