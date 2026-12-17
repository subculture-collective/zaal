import { createHash, randomUUID } from "node:crypto";

const digest = (value) => createHash("sha256").update(value).digest("base64");

// OBS WebSocket v5. Never forward raw frames or exceptions to the browser.
export function version(password, port = 4455) {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket("ws://127.0.0.1:" + port);
		const requestId = randomUUID();
		let expected = 0;
		const fail = () => finish(null);
		const timer = setTimeout(fail, 5000);
		function finish(value) {
			clearTimeout(timer);
			socket.close();
			if (value) resolve(value);
			else reject(new Error("OBS unavailable"));
		}
		socket.onerror = socket.onclose = fail;
		socket.onmessage = ({ data }) => {
			try {
				const { op, d } = JSON.parse(data);
				if (op !== expected) return fail();
				if (op === 0) {
					const { salt, challenge } = d.authentication;
					const authentication = digest(digest(password + salt) + challenge);
					expected = 2;
					socket.send(
						JSON.stringify({
							op: 1,
							d: { authentication, rpcVersion: 1, eventSubscriptions: 0 },
						}),
					);
				} else if (op === 2) {
					expected = 7;
					socket.send(
						JSON.stringify({
							op: 6,
							d: { requestId, requestType: "GetVersion" },
						}),
					);
				} else {
					if (
						d.requestId !== requestId ||
						d.requestType !== "GetVersion" ||
						!d.requestStatus.result
					)
						return fail();
					const value = d.responseData.obsVersion;
					finish(
						typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value)
							? value
							: null,
					);
				}
			} catch {
				fail();
			}
		};
	});
}

// The launcher supplies the trusted page and owner, never a page argument.
export async function pair(page, owner, query, now = Date.now) {
	const url = page.url();
	const target = new URL(url);
	if (
		target.pathname !== "/desk.html" ||
		(target.origin !== "https://zaal.subcult.tv" &&
			target.hostname !== "127.0.0.1")
	)
		throw new Error("Untrusted desk");
	let navigated = false;
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame()) navigated = true;
	});
	const me = new URL("/api/me", url).href;
	async function authorized() {
		const response = await page.request.get(me, {
			maxRedirects: 0,
			timeout: 3000,
		});
		if (!response.ok()) return false;
		const { name, role } = await response.json();
		return name === owner && ["streamer", "admin"].includes(role);
	}
	if (!(await authorized())) throw new Error("Owner required");
	const expires = now() + 60000;
	let used = false;

	await page.exposeBinding("obsVersion", async ({ frame }) => {
		if (
			navigated ||
			used ||
			frame !== page.mainFrame() ||
			page.url() !== url ||
			now() >= expires
		)
			return null;
		used = true;
		try {
			if (
				!(await authorized()) ||
				navigated ||
				page.url() !== url ||
				now() >= expires
			)
				return null;
			return await query();
		} catch {
			return null;
		}
	});
}
