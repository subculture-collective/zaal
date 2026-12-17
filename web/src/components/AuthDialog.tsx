// Log in and Sign up in a dialog over the current page (#390). Opened by Log in and Sign up in
// the top bar and by a signed-out Follow; it asks nothing of the page's own state (auth-dialog.ts
// has the rules). It reuses the forms of the account page. A sign-in tells the page with the
// session-changed signal (viewer.ts), which the account menu, the follow store and the chat
// listen for, so nothing reloads. The Shell mounts it on every page.

import { useEffect, useReducer, useRef, useState } from "react";
import {
  type Action,
  type AuthRequest,
  type Dialog,
  emailSent,
  forgetsFollow,
  openAuth,
  reasonLine,
  reduce,
  resetSent,
  showsTabs,
  start,
  type Tab,
  tabOf,
  tabTarget,
} from "../auth-dialog.ts";
import { followStore } from "../follow-store.ts";
import "../styles/account.css";
import "../styles/auth-dialog.css";
import { sessionChanged } from "../viewer.ts";
import { ResetRequest, SecondFactorForm, SignIn, SignUp } from "./AccountForms.tsx";

const tabs: { tab: Tab; label: string }[] = [
  { tab: "log-in", label: "Log in" },
  { tab: "sign-up", label: "Sign up" },
];

const focusable =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** The elements Tab can reach in the dialog, in order. */
function reachable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter(
    (element) => element.getClientRects().length > 0,
  );
}

export function AuthDialog() {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // What had the focus when the dialog opened, to give it back.
  const from = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const request = (event as CustomEvent<AuthRequest>).detail;
      // Cancelled to tell the sender that this page has a dialog.
      event.preventDefault();
      const active = document.activeElement;
      from.current = request.from ?? (active instanceof HTMLElement ? active : null);
      setDialog(start(request.opener));
    };
    window.addEventListener(openAuth, onOpen);
    return () => window.removeEventListener(openAuth, onOpen);
  }, []);

  if (!dialog) return null;
  return <Open first={dialog} from={from} onClosed={() => setDialog(null)} />;
}

function Open({
  first,
  from,
  onClosed,
}: {
  first: Dialog;
  from: React.RefObject<HTMLElement | null>;
  onClosed: () => void;
}) {
  const [dialog, move] = useReducer(reduce, first);
  const element = useRef<HTMLDialogElement>(null);
  const signedIn = useRef(false);
  const shown = useRef(false);

  // A modal: the page behind is inert, Escape closes it, and Tab stays inside.
  useEffect(() => {
    const modal = element.current;
    if (modal && !modal.open) modal.showModal();
    return () => {
      const back = from.current;
      if (back?.isConnected) back.focus();
    };
  }, [from]);

  // The first field has the focus when the dialog opens and when a form that is not a tab opens.
  // Switching tabs leaves it on the tab, so the keys keep working there.
  const { form } = dialog;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new form is what runs it.
  useEffect(() => {
    const modal = element.current;
    if (!modal) return;
    const onTab = modal.querySelector(".auth-tabs button:focus") !== null;
    if (shown.current && onTab) return;
    shown.current = true;
    modal.querySelector<HTMLElement>("input")?.focus();
  }, [form]);

  const send: (action: Action) => void = move;

  const finish = () => {
    // Signed in, the follow is carried out by the store; given up, it is dropped.
    if (forgetsFollow(dialog, signedIn.current)) followStore().forgetPending();
    onClosed();
  };

  const onSignedIn = () => {
    signedIn.current = true;
    window.dispatchEvent(new Event(sessionChanged));
    element.current?.close();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab" || !element.current) return;
    const items = reachable(element.current);
    const target = tabTarget(
      items.indexOf(document.activeElement as HTMLElement),
      items.length,
      event.shiftKey,
    );
    if (target === undefined) return;
    event.preventDefault();
    items[target]?.focus();
  };

  const reason = reasonLine(dialog);
  return (
    <dialog
      ref={element}
      className="auth-dialog"
      aria-label="Log in or sign up"
      onClose={finish}
      onCancel={(event) => {
        // Escape must finish this dialog before another opener can receive input.
        // The native close event runs later and can dismiss the next dialog.
        event.preventDefault();
        finish();
      }}
      onKeyDown={onKeyDown}
    >
      <header className="auth-head">
        {showsTabs(dialog) ? (
          <fieldset className="auth-tabs">
            <legend>Log in or sign up</legend>
            {tabs.map(({ tab, label }) => (
              <button
                key={tab}
                type="button"
                aria-pressed={tabOf(form) === tab}
                onClick={() => send({ type: "switch", to: tab })}
              >
                {label}
              </button>
            ))}
          </fieldset>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="auth-close"
          aria-label="Close"
          onClick={() => element.current?.close()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" width="20" height="20">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              d="M6 6l12 12M18 6L6 18"
            />
          </svg>
        </button>
      </header>
      {reason && <p className="auth-reason">{reason}</p>}
      <p role="status" className="auth-status">
        {dialog.notice?.text}
      </p>
      {!dialog.notice && form === "log-in" && (
        <SignIn
          heading={false}
          onSignedIn={onSignedIn}
          onChallenge={(challenge) => send({ type: "challenge", challenge })}
          onForgot={() => send({ type: "forgot" })}
        />
      )}
      {!dialog.notice && form === "sign-up" && (
        <SignUp
          heading={false}
          onStatus={() => send({ type: "sent", notice: emailSent(dialog.opener) })}
        />
      )}
      {!dialog.notice && form === "forgot" && (
        <ResetRequest onStatus={() => send({ type: "sent", notice: resetSent })} />
      )}
      {!dialog.notice && form === "two-factor" && dialog.challenge && (
        <SecondFactorForm
          challenge={dialog.challenge}
          onSignedIn={onSignedIn}
          onCancel={() => send({ type: "back" })}
        />
      )}
    </dialog>
  );
}
