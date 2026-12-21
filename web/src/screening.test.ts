import assert from "node:assert/strict";
import test from "node:test";
import { testResult } from "./screening.ts";

test("a screening test names the outcome and the rule", () => {
  assert.equal(testResult({ action: "", rule: "", logged: null }), "Would pass.");
  assert.equal(
    testResult({ action: "timeout", rule: "capitals", logged: null }),
    "Would time out the sender: capitals.",
  );
  assert.equal(
    testResult({ action: "", rule: "", logged: ["link", "capitals"] }),
    "Would pass. Logged only: link, capitals.",
  );
});
