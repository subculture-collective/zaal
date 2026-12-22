import assert from "node:assert/strict";
import test from "node:test";
import { cardStyle } from "./alert-card.ts";
import { alertText } from "./alert-queue.ts";
import { defaultStyle, newVariant } from "./alert-settings.ts";

test("an untouched style adds nothing to the source's look", () => {
  assert.deepEqual(cardStyle(defaultStyle), {});
  // A server without styles answers with none.
  assert.deepEqual(cardStyle(undefined), {});
});

test("a style sets only what it changes", () => {
  assert.deepEqual(
    cardStyle({
      ...defaultStyle,
      font: "serif",
      size: 48,
      color: "#000000",
      accent: "#ff0000",
      opacity: 50,
      padding: 0,
      radius: 0,
    }),
    {
      fontFamily: "Georgia, serif",
      fontSize: "48px",
      color: "#000000",
      borderInlineStartColor: "#ff0000",
      background: "rgba(22, 21, 35, 0.5)",
      padding: "0px",
      borderRadius: "0px",
    },
  );
  assert.deepEqual(cardStyle({ ...defaultStyle, background: "#ffffff" }), {
    background: "rgba(255, 255, 255, 0.93)",
  });
});

test("an alert's words are the message with its names, or the built-in wording", () => {
  const event = { id: "a", at: 1, type: "poll.result", name: "Pizza", amount: "12" } as const;
  assert.equal(alertText(event, ""), "Pizza won the poll with 12 votes");
  assert.equal(alertText(event, "{name}: {amount}"), "Pizza: 12");
});

test("a new variant takes the standard alert's style as its own copy", () => {
  const style = { ...defaultStyle, size: 40 };
  const variant = newVariant(style);
  assert.deepEqual(variant.style, style);
  assert.notEqual(variant.style, style);
  assert.deepEqual(newVariant().style, defaultStyle);
});
