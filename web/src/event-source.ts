import { UnauthorizedError } from "centrifuge";
import { type ChannelEvent, channelEvents, type EventGrant } from "./channel-events.ts";
import { chatConfig } from "./config.ts";

const key = "zaal.event-source";

export async function startEventSource(
  root: HTMLElement,
  receive: (event: ChannelEvent) => void,
  fail: (message: string) => void,
  ready?: (channel: string, credential: () => string) => void,
  connected?: () => void,
) {
  if (new URLSearchParams(location.search).get("setup") === "1") {
    try {
      const response = await fetch("/api/channel/events/pair", { method: "POST" });
      if (!response.ok) throw new Error();
      const { code } = await response.json();
      const instructions = document.createElement("p");
      instructions.textContent = `In OBS, add ${location.origin}${location.pathname} as a browser source. Choose Interact and paste this single-use code off air. ${code}`;
      root.replaceChildren(instructions);
    } catch {
      fail("Sign in as a streamer and reload to get a pairing code.");
    }
    return;
  }

  function prompt(message: string) {
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    input.required = true;
    input.setAttribute("aria-label", "Pairing code");
    const button = document.createElement("button");
    button.textContent = "Pair";
    form.append(message, input, button);
    form.onsubmit = (event) => {
      event.preventDefault();
      const code = input.value.trim();
      form.remove();
      void connect(code);
    };
    root.replaceChildren(form);
  }

  async function connect(initial: string) {
    let credential = initial;
    let granted = false;
    async function grant(): Promise<EventGrant> {
      const response = await fetch("/api/channel/events/source", {
        method: "POST",
        credentials: "omit",
        headers: { Authorization: `Bearer ${credential}` },
      });
      if ([401, 403].includes(response.status)) {
        if (localStorage.getItem(key) === credential) localStorage.removeItem(key);
        prompt("Pair again with a fresh code. ");
        throw new UnauthorizedError("Source access ended");
      }
      if (!response.ok) throw new Error("Source unavailable");
      const next = await response.json();
      credential = next.credential;
      localStorage.setItem(key, credential);
      if (!granted) {
        granted = true;
        ready?.(next.channel, () => credential);
      }
      return next;
    }
    try {
      const client = await channelEvents(
        chatConfig(import.meta.env, "").gatewayUrl,
        receive,
        grant,
      );
      if (connected) client.on("connected", connected);
      client.connect();
    } catch (error) {
      if (!(error instanceof UnauthorizedError))
        fail("Could not connect. Reload the source to retry.");
    }
  }
  const saved = localStorage.getItem(key);
  if (saved) await connect(saved);
  else prompt(`Open ${location.pathname}?setup=1 in your signed-in browser. `);
}
