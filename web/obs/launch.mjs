import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { connect, desk, pair } from "./bridge.mjs";

const terminal = createInterface({ input: process.stdin, output: process.stdout });
let browser;
let obs;
try {
  if (!process.stdin.isTTY) throw new Error();
  const password = readFileSync(3, "utf8").trimEnd();
  browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
  await page.goto(desk);
  const owner = await terminal.question(
    "Sign in, return to the producer desk and enter your exact account name to allow saved scene switches for 15 minutes: ",
  );
  obs = await connect(password);
  await pair(
    page,
    owner,
    obs,
    async (label) => (await terminal.question(`Allow ${JSON.stringify(label)}? [y/N] `)) === "y",
  );
  console.log("Paired. Close the desk to disconnect.");
  await page.waitForEvent("close", { timeout: 0 });
} catch {
  console.error(
    "Pairing stopped. Check the desk account, password file and local OBS WebSocket, then restart.",
  );
  process.exitCode = 1;
} finally {
  terminal.close();
  obs?.close();
  await browser?.close();
}
