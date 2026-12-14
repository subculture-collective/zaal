import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type CardChannel,
  cardPlacement,
  cardView,
  createHoverCard,
  GAP,
  HIDE_GRACE_MS,
  MARGIN,
  SHOW_DELAY_MS,
} from "./hover-card.ts";

const channel = (rest: Partial<CardChannel> = {}): CardChannel => ({
  broadcast: "alice.hang",
  name: "Alice",
  live: true,
  viewers: 3,
  category: "Chess",
  title: "Endgames",
  ...rest,
});

test("a live channel shows its viewers", () => {
  assert.deepEqual(cardView(channel()), {
    name: "Alice",
    category: "Chess",
    title: "Endgames",
    live: true,
    status: "3 viewers",
  });
  assert.equal(cardView(channel({ viewers: 1 })).status, "1 viewer");
});

test("an offline channel says Offline and keeps what else is known", () => {
  const view = cardView(channel({ live: false, viewers: 0, category: "Jazz", title: "" }));
  assert.equal(view.status, "Offline");
  assert.equal(view.live, false);
  assert.equal(view.category, "Jazz");
  assert.equal(view.title, "");
});

test("a title is one line of text and a blank one is empty", () => {
  assert.equal(cardView(channel({ title: "  Two\n\nlines   here \t" })).title, "Two lines here");
  assert.equal(cardView(channel({ title: "   " })).title, "");
  assert.equal(cardView(channel({ category: " Chess " })).category, "Chess");
});

const view = { width: 1280, height: 800 };
const card = { width: 260, height: 120 };
const row = (top: number, right = 234) => ({ left: 6, top, right, bottom: top + 44 });

test("the card goes to the right of the row, level with its top", () => {
  assert.deepEqual(cardPlacement(row(100), card, view), {
    left: 234 + GAP,
    top: 100,
    side: "right",
  });
});

test("near the bottom the card is pulled up to stay inside the window", () => {
  const placed = cardPlacement(row(780), card, view);
  assert.equal(placed.top, view.height - MARGIN - card.height);
  assert.equal(placed.side, "right");
});

test("a card taller than the window starts at the margin", () => {
  assert.equal(cardPlacement(row(300), { width: 260, height: 900 }, view).top, MARGIN);
});

test("with no room on the right the card flips to the left of the row", () => {
  const placed = cardPlacement({ left: 1000, top: 50, right: 1270, bottom: 94 }, card, view);
  assert.deepEqual(placed, { left: 1000 - GAP - card.width, top: 50, side: "left" });
});

test("with room on neither side the card stays inside the window", () => {
  const narrow = { width: 300, height: 800 };
  const placed = cardPlacement({ left: 10, top: 50, right: 290, bottom: 94 }, card, narrow);
  assert.equal(placed.side, "right");
  assert.equal(placed.left, narrow.width - MARGIN - card.width);
});

/** The hover card on a clock the test moves, recording each change. */
function setup() {
  let now = 0;
  let next = 0;
  const waiting = new Map<number, { at: number; run: () => void }>();
  const timers = {
    set(run: () => void, ms: number) {
      waiting.set(++next, { at: now + ms, run });
      return next;
    },
    clear(handle: unknown) {
      waiting.delete(handle as number);
    },
  };
  const seen: (string | undefined)[] = [];
  const hover = createHoverCard((id) => seen.push(id), timers);
  const wait = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...waiting.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      waiting.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = until;
  };
  return { hover, seen, wait };
}

test("the pointer shows the card after a short rest, not at once", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS - 1);
  assert.deepEqual(seen, []);
  wait(1);
  assert.deepEqual(seen, ["a"]);
});

test("moving down the list without resting shows no card", () => {
  const { hover, seen, wait } = setup();
  for (const id of ["a", "b", "c", "d"]) {
    hover.pointerEnter(id);
    wait(80);
    hover.pointerLeave(id);
  }
  wait(1000);
  assert.deepEqual(seen, []);
});

test("the card goes a moment after the pointer leaves the row", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.pointerLeave("a");
  wait(HIDE_GRACE_MS - 1);
  assert.deepEqual(seen, ["a"]);
  wait(1);
  assert.deepEqual(seen, ["a", undefined]);
});

test("the pointer can cross to the card and rest on it", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.pointerLeave("a");
  wait(HIDE_GRACE_MS / 2);
  hover.cardEnter();
  wait(5000);
  assert.deepEqual(seen, ["a"]);
  hover.cardLeave();
  wait(HIDE_GRACE_MS);
  assert.deepEqual(seen, ["a", undefined]);
});

test("coming back to the row in time keeps the card", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.pointerLeave("a");
  wait(HIDE_GRACE_MS / 2);
  hover.pointerEnter("a");
  wait(5000);
  assert.deepEqual(seen, ["a"]);
});

test("moving to the next row swaps the cards without showing two", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.pointerLeave("a");
  hover.pointerEnter("b");
  wait(SHOW_DELAY_MS);
  assert.deepEqual(seen, ["a", undefined, "b"]);
});

test("keyboard focus shows the card at once and blur hides it at once", () => {
  const { hover, seen } = setup();
  hover.focus("a");
  assert.deepEqual(seen, ["a"]);
  hover.blur("a");
  assert.deepEqual(seen, ["a", undefined]);
});

test("a focused row keeps its card when the pointer passes over and out", () => {
  const { hover, seen, wait } = setup();
  hover.focus("a");
  hover.pointerEnter("a");
  hover.pointerLeave("a");
  wait(1000);
  assert.deepEqual(seen, ["a"]);
});

test("blur keeps the card while the pointer is on the row", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.focus("a");
  hover.blur("a");
  wait(1000);
  assert.deepEqual(seen, ["a"]);
});

test("Escape hides the card and says it was used; with none showing it is not", () => {
  const { hover, seen } = setup();
  assert.equal(hover.escape(), false);
  hover.focus("a");
  assert.equal(hover.escape(), true);
  assert.deepEqual(seen, ["a", undefined]);
  assert.equal(hover.escape(), false);
});

test("after Escape the pointer on the same row does not bring the card back", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  hover.escape();
  wait(5000);
  assert.deepEqual(seen, ["a", undefined]);
  // Leaving and coming back is a new visit.
  hover.pointerLeave("a");
  hover.pointerEnter("a");
  wait(SHOW_DELAY_MS);
  assert.deepEqual(seen, ["a", undefined, "a"]);
});

test("close drops a card that is waiting to show", () => {
  const { hover, seen, wait } = setup();
  hover.pointerEnter("a");
  hover.close();
  wait(5000);
  assert.deepEqual(seen, []);
});
