import assert from "node:assert/strict";
import { test } from "node:test";
import { copyText, srtWithKey } from "./copy.ts";

test("copyText writes the text and says whether it worked", async () => {
  const written: string[] = [];
  const clipboard = { writeText: async (text: string) => void written.push(text) };
  assert.equal(await copyText(clipboard, "srt://192.0.2.50:4710"), true);
  assert.deepEqual(written, ["srt://192.0.2.50:4710"]);

  const refusing = {
    writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")),
  };
  assert.equal(await copyText(refusing, "x"), false);
  assert.equal(await copyText(undefined, "x"), false);
});

test("srtWithKey puts the key in the stream id", () => {
  assert.equal(
    srtWithKey("srt://192.0.2.50:4710", "a-b_c"),
    "srt://192.0.2.50:4710?streamid=a-b_c",
  );
  assert.equal(srtWithKey("srt://h:1", "a b&c"), "srt://h:1?streamid=a%20b%26c");
});
