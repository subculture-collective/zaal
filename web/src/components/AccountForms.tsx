// The forms of a signed-out visitor: sign in with a password or a passkey, sign up, ask for a
// reset link, choose a new password from one, and enter a two-factor code after a password. The
// account page lays them out one under another; the sign-in dialog (AuthDialog.tsx) shows one at
// a time, with its tabs naming the sign-in and sign-up forms, so it leaves their headings out.

import { useEffect, useState } from "react";
import {
  ApiError,
  api,
  type Challenge,
  fields,
  needsSecondFactor,
  type SignInReply,
  type User,
} from "../account-api.ts";
import { today } from "../today.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

interface Props {
  onSignedIn: (user: User) => void;
  // A password was right, and the account also needs a two-factor code.
  onChallenge: (challenge: string) => void;
}

export function SignedOutForms({
  onSignedIn,
  onChallenge,
  onStatus,
}: Props & { onStatus: (status: string) => void }) {
  return (
    <>
      <SignIn onSignedIn={onSignedIn} onChallenge={onChallenge} />
      <SignUp onStatus={onStatus} />
      <ResetRequest onStatus={onStatus} />
    </>
  );
}

interface Titled {
  /** Shows the form's heading; the dialog's tabs take its place there. */
  heading?: boolean;
}

/** Signs in, or asks for the second factor when the reply is a challenge. */
function proceed(reply: SignInReply, { onSignedIn, onChallenge }: Props) {
  if (needsSecondFactor(reply)) onChallenge(reply.challenge);
  else onSignedIn(reply);
}

export function SignIn(props: Props & Titled & { onForgot?: () => void }) {
  const { onSignedIn, heading = true, onForgot } = props;
  const [error, attempt] = useAttempt();

  const passkey = () =>
    attempt(async () => {
      const { challenge_id, options } = await api<Challenge<PublicKeyCredentialRequestOptionsJSON>>(
        "POST",
        "/api/auth/passkey/begin",
      );
      const credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey),
      });
      if (!(credential instanceof PublicKeyCredential)) throw new Error("no passkey was chosen");
      onSignedIn(
        await api<User>("POST", "/api/auth/passkey/finish", {
          challenge_id,
          credential: credential.toJSON(),
        }),
      );
    });

  return (
    <form
      className="panel"
      {...(heading ? { "aria-labelledby": "sign-in-title" } : { "aria-label": "Sign in" })}
      onSubmit={(event) => {
        event.preventDefault();
        const body = fields(event.currentTarget);
        void attempt(async () =>
          proceed(await api<SignInReply>("POST", "/api/auth/sign-in", body), props),
        );
      }}
    >
      {heading && <h2 id="sign-in-title">Sign in</h2>}
      <label>
        Email or username{" "}
        <input name="email" type="text" autoComplete="username webauthn" required />
      </label>
      <label>
        Password <input name="password" type="password" autoComplete="current-password" required />
      </label>
      <div className="actions">
        <button className="btn fill" type="submit">
          Sign in
        </button>
        <button className="btn" type="button" onClick={passkey}>
          Sign in with a passkey
        </button>
        {onForgot && (
          <button className="btn" type="button" onClick={onForgot}>
            Forgot your password?
          </button>
        )}
      </div>
      <FormError message={error} />
    </form>
  );
}

const NAME_PATTERN = /^[A-Za-z0-9_]{3,25}$/;
const signUpsPaused = "Viewer signups are paused. You can still log in or recover your account.";

function SignUpGuidance() {
  return (
    <p className="hint">
      Viewer accounts are for ages 13 and up. Your birth date stays private. You can hide your name
      from stream alerts before following.{" "}
      <a href="/viewer-guide/#privacy" target="_blank" rel="noopener">
        Privacy
      </a>{" "}
      ·{" "}
      <a href="/viewer-guide/#terms" target="_blank" rel="noopener">
        Terms
      </a>{" "}
      ·{" "}
      <a href="/viewer-guide/#rules" target="_blank" rel="noopener">
        Community rules
      </a>{" "}
      ·{" "}
      <a href="/viewer-guide/#support" target="_blank" rel="noopener">
        Help
      </a>{" "}
      or <a href="mailto:info@subcult.tv">email us</a>.
    </p>
  );
}

/** Asks, a moment after typing stops, whether a name is free; stale answers are dropped. */
function useNameCheck(name: string) {
  const [state, setState] = useState<"idle" | "checking" | "free" | "taken">("idle");
  useEffect(() => {
    if (!NAME_PATTERN.test(name)) {
      setState("idle");
      return;
    }
    setState("checking");
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/auth/name-available?${new URLSearchParams({ name })}`, {
          signal: controller.signal,
        });
        const reply = await response.json();
        setState(response.ok ? (reply.available ? "free" : "taken") : "idle");
      } catch {
        // The check is a help; submitting still reports a taken name.
        if (!controller.signal.aborted) setState("idle");
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [name]);
  return state;
}

export function SignUp({
  onStatus,
  heading = true,
}: Titled & { onStatus: (status: string) => void }) {
  const [error, attempt] = useAttempt();
  const [name, setName] = useState("");
  const [paused, setPaused] = useState(false);
  const nameState = useNameCheck(name);
  useEffect(() => {
    // A late status response must not reopen the form after a refused submission.
    void api<{ open: boolean }>("GET", "/api/auth/sign-up/status")
      .then(({ open }) => {
        if (open === false) setPaused(true);
      })
      .catch(() => {
        // If status is unavailable, the server still checks each submission.
      });
  }, []);
  if (paused) {
    return (
      <section
        className="panel"
        {...(heading ? { "aria-labelledby": "sign-up-title" } : { "aria-label": "Sign up" })}
      >
        {heading && <h2 id="sign-up-title">Sign up</h2>}
        <p role="status">{signUpsPaused}</p>
        <SignUpGuidance />
      </section>
    );
  }
  return (
    <form
      className="panel"
      {...(heading ? { "aria-labelledby": "sign-up-title" } : { "aria-label": "Sign up" })}
      onSubmit={(event) => {
        event.preventDefault();
        const body = fields(event.currentTarget);
        void attempt(async () => {
          try {
            await api("POST", "/api/auth/sign-up", body);
            onStatus("check your email for a link to confirm your address");
          } catch (error) {
            if (error instanceof ApiError && error.status === 503) {
              setPaused(true);
              return;
            }
            throw error;
          }
        });
      }}
    >
      {heading && <h2 id="sign-up-title">Sign up</h2>}
      <label>
        Email <input name="email" type="email" autoComplete="email" required />
      </label>
      <label>
        Name{" "}
        <input
          name="name"
          autoComplete="nickname"
          pattern="[A-Za-z0-9_]{3,25}"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-describedby="name-check"
          required
        />
      </label>
      <p id="name-check" aria-live="polite" hidden={nameState === "idle"}>
        {nameState === "checking" && "Checking the name..."}
        {nameState === "free" && "That name is free."}
        {nameState === "taken" && "That name is taken."}
      </p>
      <label>
        Date of birth{" "}
        <input name="birth_date" type="date" autoComplete="bday" max={today()} required />
      </label>
      <SignUpGuidance />
      <label>
        Password{" "}
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
      </label>
      <div className="actions">
        <button className="btn fill" type="submit">
          Sign up
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}

export function ResetRequest({ onStatus }: { onStatus: (status: string) => void }) {
  const [error, attempt] = useAttempt();
  return (
    <form
      className="panel"
      aria-labelledby="reset-request-title"
      onSubmit={(event) => {
        event.preventDefault();
        const body = fields(event.currentTarget);
        void attempt(async () => {
          await api("POST", "/api/auth/password-reset", body);
          onStatus("if that address has an account, we emailed it a reset link");
        });
      }}
    >
      <h2 id="reset-request-title">Forgot your password?</h2>
      <label>
        Email <input name="email" type="email" autoComplete="email" required />
      </label>
      <div className="actions">
        <button className="btn fill" type="submit">
          Send a reset link
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}

/** Opened from the emailed link, whose token is in the address bar's fragment. */
export function ResetForm(props: Props) {
  const [error, attempt] = useAttempt();
  return (
    <form
      className="panel"
      aria-labelledby="reset-title"
      onSubmit={(event) => {
        event.preventDefault();
        const token = new URLSearchParams(location.hash.slice(1)).get("reset");
        const body = fields(event.currentTarget);
        void attempt(async () => {
          const reply = await api<SignInReply>("POST", "/api/auth/password-reset/confirm", {
            token,
            ...body,
          });
          history.replaceState(history.state, "", location.pathname);
          // A reset does not turn off two-factor: an account with it still needs a code.
          proceed(reply, props);
        });
      }}
    >
      <h2 id="reset-title">Choose a new password</h2>
      <label>
        New password{" "}
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
      </label>
      <div className="actions">
        <button className="btn fill" type="submit">
          Set password
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}

/** The second step of a password sign-in on an account with two-factor. */
export function SecondFactorForm({
  challenge,
  onSignedIn,
  onCancel,
}: {
  challenge: string;
  onSignedIn: (user: User) => void;
  onCancel: () => void;
}) {
  const [error, attempt] = useAttempt();
  return (
    <form
      className="panel"
      aria-labelledby="second-factor-title"
      onSubmit={(event) => {
        event.preventDefault();
        const { code } = fields(event.currentTarget);
        void attempt(async () =>
          onSignedIn(await api<User>("POST", "/api/auth/sign-in/two-factor", { challenge, code })),
        );
      }}
    >
      <h2 id="second-factor-title">Two-factor code</h2>
      <p>Enter the 6-digit code from your authenticator app, or one of your backup codes.</p>
      <label>
        Code{" "}
        <input
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={24}
          required
        />
      </label>
      <div className="actions">
        <button className="btn fill" type="submit">
          Sign in
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Back
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}
