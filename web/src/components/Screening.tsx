// The two chat calls of channel screening, and the form that tries a message on the saved rules.
// The rules themselves are edited on the moderation settings cards (ModerationSettings.tsx).

import { useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import type { Rules } from "../moderation-settings.ts";
import { type ScreenTest, testResult } from "../screening.ts";

async function call<T>(method: string, data: object) {
  const { gatewayUrl } = chatConfig(import.meta.env, "");
  const { client } = await openSession(gatewayUrl);
  try {
    client.connect();
    const reply = await client.rpc(method, data);
    return reply.data as T;
  } finally {
    client.disconnect();
  }
}

/** Reads the channel's rules, or saves `rules` whole and returns them. */
export const screening = (channel: string, rules?: Rules) =>
  call<Rules>("chat:screening", { channel, rules });

// Tries a sample on the saved rules. The message goes nowhere else.
export function ScreeningTest({ channel }: { channel: string }) {
  const [result, setResult] = useState("");
  const [testing, setTesting] = useState(false);
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        const text = String(new FormData(event.currentTarget).get("sample"));
        setTesting(true);
        try {
          setResult(testResult(await call<ScreenTest>("chat:screentest", { channel, text })));
        } catch (error) {
          setResult((error as Error).message);
        } finally {
          setTesting(false);
        }
      }}
    >
      <h3>Test a message</h3>
      <p>
        See what the saved rules would do to a viewer's message. Nothing is sent to chat or logged.
        Rate and repeat limits depend on earlier messages, so they are not tested.
      </p>
      <label>
        Test <input name="sample" required maxLength={500} onChange={() => setResult("")} />
      </label>{" "}
      <button type="submit" className="btn" disabled={testing}>
        Test message
      </button>
      <p aria-live="polite">{result}</p>
    </form>
  );
}
