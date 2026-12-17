export const screens = { starting: "Starting Soon", brb: "Be Right Back", ending: "Ending" };
export interface Presentation {
  screen?: keyof typeof screens;
  title?: string;
  until?: string;
  next?: string;
  link?: string;
}
