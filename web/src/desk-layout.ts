// The layouts of the desk's Live controls section (#773): the panels it can show, the presets,
// and the edits the Edit layout mode makes. The server keeps each person's saved layouts
// (control/layout) and checks only their shape, so everything here also tidies what it reads.
// No DOM, so it runs under `node --test`.
//
// To add a panel to Live controls, add it to PANELS, give it a place in the presets where it
// belongs, and give DeskLayout its element in ProducerDesk.tsx; TypeScript refuses the desk until
// every panel has one.

export const PANELS = {
  "quick-actions": "Quick actions",
  "stream-details": "Stream details",
  markers: "Markers",
  "mix-commands": "Mix commands",
  "stage-mix": "Stage mix",
  "local-obs": "Local OBS",
  activity: "Activity",
} as const;

export type PanelId = keyof typeof PANELS;
export const PANEL_IDS = Object.keys(PANELS) as PanelId[];

/** A panel's width in quarters of the desk. Phones show every panel full width. */
export const MIN_WIDTH = 1;
export const MAX_WIDTH = 4;

export interface Place {
  id: PanelId;
  width: number;
}

export interface Layout {
  id: string;
  name: string;
  /** The preset it started from, which Reset returns it to. */
  base: PresetId;
  panels: Place[];
}

/** What the server stores: the saved layouts, and the open one (a layout's ID or "preset:<id>"). */
export interface LayoutDoc {
  active: string;
  layouts: Layout[];
}

export type PresetId = "standard" | "essentials" | "moderation" | "wide";

const place = (id: PanelId, width: number): Place => ({ id, width });

/** The layouts everyone has. Standard has every panel the desk had before layouts, and is the default. */
export const PRESETS: Record<PresetId, { name: string; panels: Place[] }> = {
  standard: {
    name: "Standard",
    panels: [
      place("quick-actions", 4),
      // Panels of about the same height share a row, so neither leaves a hole beside the other.
      place("stream-details", 2),
      place("mix-commands", 2),
      place("markers", 2),
      place("activity", 2),
      place("stage-mix", 2),
      place("local-obs", 2),
    ],
  },
  essentials: {
    name: "Essentials",
    panels: [
      place("quick-actions", 4),
      place("stream-details", 2),
      place("activity", 2),
      place("markers", 2),
    ],
  },
  // Chat's modes are in the quick actions, and what happens in chat is the activity feed.
  moderation: {
    name: "Moderation",
    panels: [place("quick-actions", 4), place("activity", 3), place("markers", 1)],
  },
  wide: { name: "Wide", panels: PANEL_IDS.map((id) => place(id, MAX_WIDTH)) },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];
const presetKey = (id: PresetId) => `preset:${id}`;
export const DEFAULT_ACTIVE = presetKey("standard");
export const EMPTY: LayoutDoc = { active: DEFAULT_ACTIVE, layouts: [] };

/** How a width reads aloud and on the handle. */
export function widthLabel(width: number): string {
  return ["Quarter width", "Half width", "Three quarters", "Full width"][width - 1] ?? "";
}

const isPanel = (id: unknown): id is PanelId => typeof id === "string" && id in PANELS;
const isPreset = (id: unknown): id is PresetId => typeof id === "string" && id in PRESETS;
const clamp = (width: number) =>
  Number.isFinite(width) ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width))) : 2;

/** Panels as given, without names this desk no longer has, repeats or odd widths. */
export function tidyPanels(panels: unknown): Place[] {
  if (!Array.isArray(panels)) return [];
  const seen = new Set<string>();
  return panels.flatMap((p) => {
    if (!p || !isPanel(p.id) || seen.has(p.id)) return [];
    seen.add(p.id);
    return [place(p.id, clamp(p.width))];
  });
}

/** The server's reply as the desk can use it. Anything unreadable is the default. */
export function tidyDoc(raw: unknown): LayoutDoc {
  if (!raw || typeof raw !== "object") return EMPTY;
  const { active, layouts } = raw as Partial<Record<keyof LayoutDoc, unknown>>;
  const saved = (Array.isArray(layouts) ? layouts : []).flatMap((l): Layout[] =>
    l && typeof l.id === "string" && typeof l.name === "string" && l.name.trim()
      ? [
          {
            id: l.id,
            name: l.name.trim(),
            base: isPreset(l.base) ? l.base : "standard",
            panels: tidyPanels(l.panels),
          },
        ]
      : [],
  );
  const doc = { active: typeof active === "string" ? active : DEFAULT_ACTIVE, layouts: saved };
  return { ...doc, active: find(doc) ? doc.active : DEFAULT_ACTIVE };
}

/** The open layout: a saved one, or a preset (with no ID to save under). */
export interface Open {
  saved?: Layout;
  preset?: PresetId;
  name: string;
  base: PresetId;
  panels: Place[];
}

function find(doc: LayoutDoc): Open | undefined {
  const saved = doc.layouts.find((l) => l.id === doc.active);
  if (saved) return { saved, name: saved.name, base: saved.base, panels: saved.panels };
  const id = doc.active.startsWith("preset:") ? doc.active.slice(7) : "";
  if (!isPreset(id)) return undefined;
  return { preset: id, name: PRESETS[id].name, base: id, panels: PRESETS[id].panels };
}

export function openLayout(doc: LayoutDoc): Open {
  return find(doc) ?? (find(EMPTY) as Open);
}

/** The choices of the layout menu, saved layouts first. */
export function choices(doc: LayoutDoc) {
  return {
    saved: doc.layouts.map((l) => ({ value: l.id, label: l.name })),
    presets: PRESET_IDS.map((id) => ({ value: presetKey(id), label: PRESETS[id].name })),
  };
}

export const choose = (doc: LayoutDoc, active: string): LayoutDoc => ({ ...doc, active });

/** A name no saved layout has yet: the wish, or the wish with a number after it. */
export function freeName(doc: LayoutDoc, wish: string): string {
  const taken = new Set(doc.layouts.map((l) => l.name.toLowerCase()));
  if (!taken.has(wish.toLowerCase())) return wish;
  for (let n = 2; ; n++) if (!taken.has(`${wish} ${n}`.toLowerCase())) return `${wish} ${n}`;
}

/** Saves an edited layout over its own, or as a new one, and opens it. */
export function save(doc: LayoutDoc, layout: Layout): LayoutDoc {
  const exists = doc.layouts.some((l) => l.id === layout.id);
  return {
    active: layout.id,
    layouts: exists
      ? doc.layouts.map((l) => (l.id === layout.id ? layout : l))
      : [...doc.layouts, layout],
  };
}

/** Removes a saved layout. When it was open, the desk goes back to Standard. */
export function remove(doc: LayoutDoc, id: string): LayoutDoc {
  return {
    active: doc.active === id ? DEFAULT_ACTIVE : doc.active,
    layouts: doc.layouts.filter((l) => l.id !== id),
  };
}

/** Puts a saved layout's panels back to the preset it started from. */
export function reset(doc: LayoutDoc, id: string): LayoutDoc {
  return {
    ...doc,
    layouts: doc.layouts.map((l) => (l.id === id ? { ...l, panels: PRESETS[l.base].panels } : l)),
  };
}

/** Moves a panel earlier (-1) or later (+1). At either end it stays. */
export function movePanel(panels: Place[], id: PanelId, step: number): Place[] {
  const from = panels.findIndex((p) => p.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= panels.length) return panels;
  const next = [...panels];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function resizePanel(panels: Place[], id: PanelId, width: number): Place[] {
  return panels.map((p) => (p.id === id ? place(id, clamp(width)) : p));
}

export const removePanel = (panels: Place[], id: PanelId) => panels.filter((p) => p.id !== id);

/** Adds a panel at the end, at half width, unless it is already shown. */
export function addPanel(panels: Place[], id: PanelId): Place[] {
  return panels.some((p) => p.id === id) ? panels : [...panels, place(id, 2)];
}

/** The panels the layout does not show, which Add panel offers. */
export const hidden = (panels: Place[]) =>
  PANEL_IDS.filter((id) => !panels.some((p) => p.id === id));

/** The width a pointer at x asks for, for a panel whose left edge is at left on a desk this wide. */
export function widthAt(x: number, left: number, desk: number): number {
  return clamp(((x - left) / desk) * MAX_WIDTH);
}
