import assert from "node:assert/strict";
import { test } from "node:test";
import { fileName, filePath, fileSize } from "./recording-file.ts";

test("a recording's file is named after its title and day", () => {
  const started_at = new Date(2026, 0, 9, 22, 30).toISOString();
  assert.equal(fileName({ id: "x", title: "Night one", started_at }), "Night one 2026-01-09.mp4");
  assert.equal(
    fileName({ id: "20260109T223000Z", started_at: null }),
    "Past broadcast 20260109T223000Z.mp4",
  );
  assert.equal(filePath("alice.hang", "x"), "/api/vods/alice.hang/x/download.mp4");
});

test("the size is in words, and a refusal is the server's own", async (t) => {
  const answer = (response: Response) => t.mock.method(globalThis, "fetch", async () => response);
  const part = (size: number) =>
    new Response("x", { status: 206, headers: { "Content-Range": `bytes 0-0/${size}` } });
  answer(part(1_420_000_000));
  assert.equal(await fileSize("/x"), "1.4 GB");
  answer(part(4_763_666));
  assert.equal(await fileSize("/x"), "5 MB");
  answer(Response.json({ error: "try again in a minute" }, { status: 503 }));
  await assert.rejects(fileSize("/x"), /try again in a minute/);
});
