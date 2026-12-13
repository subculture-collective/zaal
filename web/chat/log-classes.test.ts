import assert from "node:assert/strict";
import { test } from "node:test";
import { logClasses } from "./log-classes.ts";
import { defaultSettings } from "./settings.ts";

test("the default settings give a log only its size", () => {
  assert.equal(logClasses(defaultSettings), "size-medium");
});

test("each setting that differs from the default adds its class", () => {
  assert.equal(
    logClasses({
      ...defaultSettings,
      textSize: "xlarge",
      timestamps: false,
      badges: false,
      compact: true,
      striped: true,
      colors: false,
    }),
    "size-xlarge no-time no-badges compact striped plain-names",
  );
});
