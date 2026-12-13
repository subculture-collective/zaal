import assert from "node:assert/strict";
import { test } from "node:test";
import { clockHours, formatTime, localClock } from "./clock.ts";

// A local time, so that the expected text does not depend on the machine's zone.
const at = (hour: number, minute = 53, second = 20) =>
  new Date(2026, 11, 12, hour, minute, second).getTime();

test("a row's time is in 12 or 24 hours as chosen, with the seconds", () => {
  assert.match(formatTime(at(18), "12"), /^6:53:20\s?PM$/i);
  assert.equal(formatTime(at(18), "24"), "18:53:20");
  assert.match(formatTime(at(7), "12"), /^7:53:20\s?AM$/i);
});

test("midnight and noon read as 0 and 12 hours, never 24", () => {
  assert.equal(formatTime(at(0, 5, 9), "24"), "00:05:09");
  assert.match(formatTime(at(0, 5, 9), "12"), /^12:05:09\s?AM$/i);
  assert.match(formatTime(at(12, 0, 0), "12"), /^12:00:00\s?PM$/i);
});

test("auto uses the cycle of the browser's locale, which is what clockHours names", () => {
  const cycle = localClock();
  assert.equal(clockHours("auto"), cycle);
  assert.equal(formatTime(at(18), "auto"), formatTime(at(18), cycle));
  assert.equal(clockHours("12"), "12");
  assert.equal(clockHours("24"), "24");
});
