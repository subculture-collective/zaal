import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { WebSocketServer } from "ws";
import { connect, controls, pair } from "./bridge.mjs";

const scene = { sceneUuid: "a", sceneName: "Intro" };
const camera = { sourceName: "Camera", sourceUuid: "b", sceneItemId: 1, sceneItemEnabled: true };
test("a replaced scene item cannot inherit approval", async () => {
  let item = camera;
  const actions = await controls(
    {
      async request(type) {
        if (type === "GetSceneList") return { scenes: [scene] };
        assert.equal(type, "GetSceneItemList");
        return { sceneItems: [item] };
      },
    },
    () => true,
  );
  item = { ...camera, sourceUuid: "replacement" };
  await assert.rejects(
    actions[1].run(() => true),
    /unavailable/,
  );
});

test("desk controls only locally approved actions until session replacement", async (t) => {
  const password = randomUUID();
  const writes = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 35126 });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  server.on("connection", (socket) => {
    const send = (op, d) => socket.send(JSON.stringify({ op, d }));
    send(0, { authentication: { salt: "s", challenge: "c" } });
    socket.on("message", (raw) => {
      const { op, d } = JSON.parse(String(raw));
      if (op === 1) {
        const hash = (value) => createHash("sha256").update(value).digest("base64");
        if (d.authentication !== hash(`${hash(`${password}s`)}c`)) return socket.close();
        return send(2, { negotiatedRpcVersion: 1 });
      }
      const { requestType, requestId, requestData } = d;
      let responseData;
      if (requestType === "GetSceneList") responseData = { scenes: [scene] };
      else if (requestType === "GetSceneItemList")
        responseData = {
          sceneItems: [camera, { ...camera, sourceName: "Private", sceneItemId: 2 }],
        };
      else writes.push({ requestType, requestData });
      send(7, { requestType, requestId, responseData, requestStatus: { result: true } });
    });
  });
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const vite = await createServer({
    server: {
      https: { key: pem, cert: pem },
      host: "127.0.0.1",
      port: 35127,
      strictPort: true,
      hmr: false,
    },
    plugins: [
      {
        name: "fixture",
        configureServer(v) {
          v.middlewares.use("/api", (req, res) => {
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify(
                req.url === "/me"
                  ? { name: "Alice", role: "streamer" }
                  : { channels: [], title: "Music", category: "Music" },
              ),
            );
          });
        },
      },
    ],
  });
  await vite.listen();
  t.after(() => vite.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(10000);
  const url = "https://127.0.0.1:35127/desk.html";
  const login = () =>
    page.context().addCookies([
      {
        name: "__Host-session",
        value: randomUUID(),
        secure: true,
        httpOnly: true,
        url: `${new URL(url).origin}/`,
      },
    ]);
  await login();
  await page.goto(url);
  await page.getByText(/Disconnected.*launcher/).waitFor();
  await assert.rejects(connect("wrong", 35126));
  await assert.rejects(pair(page, "Bob", await connect(password, 35126), () => true, url));
  await pair(
    page,
    "Alice",
    await connect(password, 35126),
    (label) => label.includes("Camera"),
    url,
  );
  assert.equal(await page.evaluate(() => window.zaalOBS("StopStream")), null);
  assert.equal(await page.evaluate(() => window.zaalOBS(2)), null);
  await page.getByText("Switch to Intro").click();
  await page.getByText(/Toggle Camera/).click();
  await page
    .getByText(/Toggle Camera/)
    .and(page.locator(":enabled"))
    .waitFor();
  assert.deepEqual(writes, [
    { requestType: "SetCurrentProgramScene", requestData: { sceneUuid: "a" } },
    {
      requestType: "SetSceneItemEnabled",
      requestData: { sceneUuid: "a", sceneItemId: 1, sceneItemEnabled: false },
    },
  ]);
  await login();
  await page.getByText("Switch to Intro").click();
  await page.getByText(/Disconnected.*launcher/).waitFor();
  await page.getByLabel("Stream title").fill("Still working");
  assert.equal(writes.length, 2);
});

for (const cause of ["expiry", "navigation", "role change", "disconnect"]) {
  test(`${cause} revokes controls`, async () => {
    let time = 0,
      role = "admin",
      open = true,
      invoke,
      navigate;
    const frame = {};
    const url = "https://zaal.subcult.tv/desk.html";
    const page = {
      url: () => url,
      mainFrame: () => frame,
      context: () => ({ cookies: async () => [{ name: "__Host-session", value: "fixture" }] }),
      request: {
        get: async () => ({ ok: () => true, json: async () => ({ name: "Alice", role }) }),
      },
      on: (_, handler) => {
        navigate = handler;
      },
      once: () => {},
      exposeBinding: async (_, handler) => {
        invoke = handler;
      },
    };
    const writes = [];
    const obs = {
      connected: () => open,
      close: () => {
        open = false;
      },
      async request(type) {
        if (type === "GetSceneList") return { scenes: [scene] };
        if (type === "GetSceneItemList") return { sceneItems: [] };
        writes.push(type);
      },
    };
    await pair(
      page,
      "Alice",
      obs,
      () => false,
      url,
      () => time,
    );
    try {
      assert.equal(await invoke({ frame: {} }, 0), null);
      assert.deepEqual(await invoke({ frame }), ["Switch to Intro"]);
      if (cause === "expiry") time = 900000;
      if (cause === "navigation") navigate(frame);
      if (cause === "role change") role = "viewer";
      if (cause === "disconnect") obs.close();
      assert.equal(await invoke({ frame }, 0), null);
      assert.deepEqual(writes, []);
    } finally {
      navigate(frame);
    }
  });
}
