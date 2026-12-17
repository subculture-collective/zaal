import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "../../web/node_modules/playwright/index.mjs";
import { pair, version } from "./pair.mjs";

test("only the paired desk can ask once while signed in", async (t) => {
	let owner = "alice";
	const requests = [];
	const server = createServer((req, res) => {
		requests.push(req.url);
		if (req.url === "/desk.html")
			res.setHeader("Set-Cookie", "session=fixture; HttpOnly; SameSite=Strict");
		if (req.url === "/api/me" && req.headers.cookie !== "session=fixture") {
			res.writeHead(401);
			return res.end();
		}
		if (req.url === "/api/me")
			return res.end(JSON.stringify({ name: owner, role: "streamer" }));
		res.setHeader("Content-Type", "text/html");
		res.end("<iframe src='about:blank'></iframe>");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const url = "http://127.0.0.1:" + server.address().port + "/desk.html";
	let calls = 0;
	let clock = 0;
	const secret = randomBytes(24).toString("hex");
	const desk = async (query) => {
		const page = await browser.newPage();
		await page.goto(url);
		await pair(page, "alice", query, () => clock);
		return page;
	};
	const ask = (page) => page.evaluate(() => window.obsVersion());
	const query = () => {
		calls++;
		return "30.2.3";
	};
	const page = await desk(query);
	assert.equal(await ask(page.frames()[1]), null);
	assert.deepEqual(await Promise.all([ask(page), ask(page)]), ["30.2.3", null]);
	const expired = await desk(query);
	clock += 60000;
	assert.equal(await ask(expired), null);
	const signedOut = await desk(query);
	await signedOut.context().clearCookies();
	assert.equal(await ask(signedOut), null);
	const switched = await desk(query);
	owner = "bob";
	assert.equal(await ask(switched), null);
	owner = "alice";
	const reloaded = await desk(query);
	await reloaded.reload();
	assert.equal(await ask(reloaded), null);
	assert.equal(calls, 1);
	if (process.env.OBS_PROOF) {
		const { readFileSync } = await import("node:fs");
		const password = readFileSync(0, "utf8").trim();
		assert.ok(password.length >= 16);
		const denied = await desk(() => version(secret, 34455));
		assert.equal(await ask(denied), null);
		const live = await desk(() => version(password, 34455));
		const result = await ask(live);
		assert.match(result, /^\d+\.\d+\.\d+$/);
		assert.ok(
			!JSON.stringify([requests, process.argv, await live.content()]).includes(
				password,
			),
		);
		console.log("OBS version", result);
	}
	const failed = await desk(() => {
		throw new Error(secret);
	});
	assert.equal(await ask(failed), null);
	assert.ok(
		!JSON.stringify([requests, process.argv, await failed.content()]).includes(
			secret,
		),
	);
});
