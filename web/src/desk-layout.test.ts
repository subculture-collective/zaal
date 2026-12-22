import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPanel,
  choices,
  DEFAULT_ACTIVE,
  freeName,
  hidden,
  type Layout,
  movePanel,
  openLayout,
  PANEL_IDS,
  PRESETS,
  remove,
  removePanel,
  reset,
  resizePanel,
  save,
  tidyDoc,
  widthAt,
} from "./desk-layout.ts";

const mine: Layout = {
  id: "l-1",
  name: "Late show",
  base: "essentials",
  panels: [
    { id: "activity", width: 4 },
    { id: "markers", width: 1 },
  ],
};

test("every preset shows known panels once, and Wide shows them all full width", () => {
  for (const preset of Object.values(PRESETS)) {
    const ids = preset.panels.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, preset.name);
  }
  assert.deepEqual(
    PRESETS.wide.panels.map((p) => [p.id, p.width]),
    PANEL_IDS.map((id) => [id, 4]),
  );
});

test("nothing saved, or a reply it cannot read, opens Standard", () => {
  for (const raw of [null, "x", { active: "", layouts: [] }, { active: "gone", layouts: "x" }]) {
    const open = openLayout(tidyDoc(raw));
    assert.equal(open.preset, "standard");
    assert.equal(open.panels, PRESETS.standard.panels);
  }
});

test("a saved layout drops panels the desk no longer has, repeats and odd widths", () => {
  const doc = tidyDoc({
    active: "l-1",
    layouts: [
      {
        id: "l-1",
        name: " Late show ",
        base: "nope",
        panels: [
          { id: "activity", width: 9 },
          { id: "retired", width: 2 },
          { id: "activity", width: 1 },
          { id: "markers", width: 0 },
          { id: "local-obs" },
        ],
      },
      { id: "l-2", name: "  ", panels: [] },
    ],
  });
  assert.deepEqual(doc.layouts, [
    {
      id: "l-1",
      name: "Late show",
      base: "standard",
      panels: [
        { id: "activity", width: 4 },
        { id: "markers", width: 1 },
        { id: "local-obs", width: 2 },
      ],
    },
  ]);
  assert.equal(openLayout(doc).saved?.id, "l-1");
});

test("the menu lists saved layouts, then the presets", () => {
  const { saved, presets } = choices({ active: "l-1", layouts: [mine] });
  assert.deepEqual(saved, [{ value: "l-1", label: "Late show" }]);
  assert.deepEqual(
    presets.map((p) => p.label),
    ["Standard", "Essentials", "Moderation", "Wide"],
  );
});

test("saving, renaming, resetting and deleting", () => {
  let doc = save({ active: "preset:wide", layouts: [] }, mine);
  assert.equal(doc.active, "l-1");
  doc = save(doc, { ...mine, name: "Early show" });
  assert.deepEqual(
    doc.layouts.map((l) => l.name),
    ["Early show"],
  );
  doc = reset(doc, "l-1");
  assert.deepEqual(doc.layouts[0].panels, PRESETS.essentials.panels);
  assert.equal(doc.layouts[0].name, "Early show");
  assert.equal(freeName(doc, "Early show"), "Early show 2");
  assert.equal(freeName(doc, "Other"), "Other");
  assert.deepEqual(remove(doc, "l-1"), { active: DEFAULT_ACTIVE, layouts: [] });
  assert.equal(remove({ ...doc, active: "preset:wide" }, "l-1").active, "preset:wide");
});

test("moving, resizing, adding and removing panels", () => {
  const panels = mine.panels;
  assert.deepEqual(
    movePanel(panels, "markers", -1).map((p) => p.id),
    ["markers", "activity"],
  );
  assert.equal(movePanel(panels, "activity", -1), panels);
  assert.equal(movePanel(panels, "markers", 1), panels);
  assert.deepEqual(resizePanel(panels, "markers", 7)[1], { id: "markers", width: 4 });
  assert.deepEqual(resizePanel(panels, "markers", 0)[1], { id: "markers", width: 1 });
  assert.deepEqual(addPanel(panels, "local-obs").at(-1), { id: "local-obs", width: 2 });
  assert.equal(addPanel(panels, "markers"), panels);
  assert.deepEqual(
    removePanel(panels, "activity").map((p) => p.id),
    ["markers"],
  );
  assert.equal(hidden(panels).length, PANEL_IDS.length - 2);
});

test("a drag asks for the width its pointer reaches", () => {
  assert.equal(widthAt(150, 100, 800), 1);
  assert.equal(widthAt(500, 100, 800), 2);
  assert.equal(widthAt(2000, 100, 800), 4);
});
