// Offers a new confirmation link to a signed-in account whose email address is not confirmed.
// No sign-in allows that today; a channel can ask chatters to have confirmed one.

import { useState } from "react";
import { api } from "../account-api.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

export function ConfirmEmailPrompt({ email }: { email: string }) {
  const [error, attempt] = useAttempt();
  const [sent, setSent] = useState(false);
  return (
    <form
      id="confirm-email"
      className="panel"
      aria-labelledby="confirm-email-title"
      onSubmit={(event) => {
        event.preventDefault();
        void attempt(async () => {
          await api("POST", "/api/me/email/verify");
          setSent(true);
        });
      }}
    >
      <h2 id="confirm-email-title">Confirm your email address</h2>
      <p className="hint">
        {sent
          ? `We sent a link to ${email}. Open it to confirm your address.`
          : `${email} is not confirmed yet. Some channels ask for a confirmed address before you chat.`}
      </p>
      <div className="actions">
        <button className="btn fill" type="submit">
          {sent ? "Send another link" : "Send a confirmation link"}
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}
