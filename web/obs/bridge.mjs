import { createHash, randomUUID } from "node:crypto";

const digest = (value) => createHash("sha256").update(value).digest("base64");
const unavailable = () => new Error("OBS unavailable");

// One outstanding v5 exchange. Any protocol error or timeout ends the connection.
export async function connect(password, port = 4455) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  let pending;
  function close() {
    pending?.(null);
    socket.close();
  }
  socket.onerror = socket.onclose = close;
  socket.onmessage = ({ data }) => {
    try {
      if (!pending) return close();
      pending(JSON.parse(data));
    } catch {
      close();
    }
  };
  async function exchange(op, outgoing) {
    try {
      const frame = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(unavailable()), 5000);
        pending = (value) => {
          clearTimeout(timer);
          pending = undefined;
          resolve(value);
        };
        if (outgoing) socket.send(JSON.stringify(outgoing));
      });
      if (frame?.op !== op) throw unavailable();
      return frame.d;
    } catch {
      close();
      throw unavailable();
    }
  }
  try {
    const { salt, challenge } = (await exchange(0)).authentication;
    if (!salt || !challenge || !password) throw unavailable();
    const authentication = digest(digest(password + salt) + challenge);
    await exchange(2, { op: 1, d: { authentication, rpcVersion: 1, eventSubscriptions: 0 } });
  } catch {
    close();
    throw unavailable();
  }
  return {
    close,
    connected: () => socket.readyState === WebSocket.OPEN,
    async request(requestType, requestData = {}) {
      const requestId = randomUUID();
      const result = await exchange(7, { op: 6, d: { requestType, requestId, requestData } });
      if (
        result.requestId !== requestId ||
        result.requestType !== requestType ||
        result.requestStatus?.result !== true
      ) {
        close();
        throw unavailable();
      }
      return result.responseData;
    },
  };
}

export async function controls(obs, approve) {
  const actions = [];
  const { scenes } = await obs.request("GetSceneList");
  for (const { sceneUuid, sceneName } of scenes) {
    if (!sceneUuid) throw unavailable();
    actions.push({
      label: `Switch to ${sceneName}`,
      run: () => obs.request("SetCurrentProgramScene", { sceneUuid }),
    });
    const items = async () => (await obs.request("GetSceneItemList", { sceneUuid })).sceneItems;
    for (const { sceneItemId, sourceName, sourceUuid } of await items()) {
      if (!sourceUuid || !Number.isInteger(sceneItemId)) continue;
      const label = `Toggle ${sourceName} in ${sceneName} (#${sceneItemId})`;
      if (!(await approve(label))) continue;
      actions.push({
        label,
        async run(check) {
          const current = (await items()).find(
            (item) => item.sceneItemId === sceneItemId && item.sourceUuid === sourceUuid,
          );
          if (typeof current?.sceneItemEnabled !== "boolean" || !(await check()))
            throw unavailable();
          await obs.request("SetSceneItemEnabled", {
            sceneUuid,
            sceneItemId,
            sceneItemEnabled: !current.sceneItemEnabled,
          });
        },
      });
    }
  }
  return actions;
}

export const desk = "https://zaal.subcult.tv/desk.html";

export async function pair(page, owner, obs, approve, url = desk, now = Date.now) {
  const cookie = async () =>
    (await page.context().cookies(url)).find((c) => c.name === "__Host-session")?.value;
  let revoked = false;
  let timer;
  function revoke() {
    if (revoked) return;
    revoked = true;
    clearTimeout(timer);
    obs.close();
  }
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) revoke();
  });
  page.once("close", revoke);
  const session = await cookie();
  let expires = Infinity;
  const valid = () => !revoked && page.url() === url && obs.connected() && now() < expires;
  async function authorized() {
    if (!session || !valid() || (await cookie()) !== session) return false;
    const response = await page.request.get(new URL("/api/me", url).href, {
      maxRedirects: 0,
      timeout: 3000,
    });
    if (!response.ok()) return false;
    const { name, role } = await response.json();
    return (
      name === owner &&
      ["streamer", "admin"].includes(role) &&
      (await cookie()) === session &&
      valid()
    );
  }
  try {
    if (!(await authorized())) throw unavailable();
    const actions = await controls(obs, approve);
    if (!(await authorized())) throw unavailable();
    expires = now() + 15 * 60_000;
    timer = setTimeout(revoke, 15 * 60_000);
    let busy = false;
    await page.exposeBinding("zaalOBS", async ({ frame }, index) => {
      if (frame !== page.mainFrame() || busy || !valid()) return null;
      if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= actions.length))
        return null;
      busy = true;
      try {
        if (!(await authorized())) throw unavailable();
        if (index !== undefined) await actions[index].run(authorized);
        return valid() ? actions.map((action) => action.label) : null;
      } catch {
        revoke();
        return null;
      } finally {
        busy = false;
      }
    });
  } catch {
    revoke();
    throw unavailable();
  }
}
