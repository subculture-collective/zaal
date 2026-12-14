// The sign-in dialog (#390), with no React: which form each opener asks for, what the dialog says,
// how it moves between its forms, and what closing it does. components/AuthDialog.tsx draws it.
// Anything on a page asks for it with requestAuth; a page with no dialog gets false and goes to
// /account.html instead.

/** What opened the dialog. */
export type Opener =
  | { kind: "log-in" }
  | { kind: "sign-up" }
  // A signed-out Follow; `name` is the channel's display name.
  | { kind: "follow"; name: string };

/** The forms the dialog shows. Forgot and two-factor belong to Log in. */
export type Form = "log-in" | "sign-up" | "forgot" | "two-factor";

/** The two tabs in the dialog's header. */
export type Tab = "log-in" | "sign-up";

/** A message that takes the place of the form. */
export interface Notice {
  /** `email-sent`: a sign-up waits for the emailed link. `reset-sent`: a reset link was asked for. */
  kind: "email-sent" | "reset-sent";
  text: string;
}

export interface Dialog {
  opener: Opener;
  form: Form;
  /** Set on the two-factor form: the single-use challenge a password sign-in returned. */
  challenge?: string;
  notice?: Notice;
}

export type Action =
  | { type: "switch"; to: Tab }
  | { type: "forgot" }
  | { type: "challenge"; challenge: string }
  | { type: "back" }
  | { type: "sent"; notice: Notice };

/** The event a page sends to open the dialog; the dialog cancels it to say it will. */
export const openAuth = "zaal-open-auth";

export interface AuthRequest {
  opener: Opener;
  /** The element to give the focus back to; the focused one when missing. */
  from?: HTMLElement | null;
}

/** Asks the page's dialog to open. False when the page has none, and the caller goes elsewhere. */
export function requestAuth(opener: Opener, from?: HTMLElement | null): boolean {
  const request = new CustomEvent<AuthRequest>(openAuth, {
    cancelable: true,
    detail: { opener, from },
  });
  return !window.dispatchEvent(request);
}

/** Follow and Sign up open on the sign-up form; Log in opens on the log-in form. */
export function start(opener: Opener): Dialog {
  return { opener, form: opener.kind === "log-in" ? "log-in" : "sign-up" };
}

/** The tab a form sits under. */
export function tabOf(form: Form): Tab {
  return form === "sign-up" ? "sign-up" : "log-in";
}

/** The header's tabs go while a code is asked for: the only ways on are the code and Back. */
export function showsTabs(dialog: Dialog): boolean {
  return dialog.form !== "two-factor";
}

/** What the dialog moves to for each thing that happens in it. */
export function reduce(dialog: Dialog, action: Action): Dialog {
  const { opener } = dialog;
  switch (action.type) {
    case "switch":
      return { opener, form: action.to };
    case "forgot":
      return { opener, form: "forgot" };
    case "challenge":
      return { opener, form: "two-factor", challenge: action.challenge };
    case "back":
      return { opener, form: "log-in" };
    case "sent":
      return { ...dialog, notice: action.notice };
  }
}

/** The line above the form: why the viewer is asked, when they came from Follow. */
export function reasonLine(dialog: Dialog): string | undefined {
  const { opener } = dialog;
  if (opener.kind !== "follow") return undefined;
  const tab = tabOf(dialog.form);
  if (dialog.form === "two-factor" || dialog.form === "forgot") return undefined;
  if (tab === "log-in") return `Log in to follow ${opener.name}.`;
  return `Sign up to follow ${opener.name}. Their channel goes in your sidebar, the bell tells you when they go live, and you choose which channels notify you.`;
}

/** What a sign-up says once the server has sent the confirmation link. */
export function emailSent(opener: Opener): Notice {
  const follow =
    opener.kind === "follow"
      ? ` Open it in this browser and we will follow ${opener.name} for you.`
      : "";
  return {
    kind: "email-sent",
    text: `Check your email for a link to confirm your address.${follow}`,
  };
}

export const resetSent: Notice = {
  kind: "reset-sent",
  text: "If that address has an account, we emailed it a reset link.",
};

/**
 * Whether closing the dialog forgets the Follow that opened it. Signed in, the follow is carried
 * out; waiting for the emailed link, it is kept for the page the link leads back to; otherwise
 * the viewer gave up, and the click is dropped.
 */
export function forgetsFollow(dialog: Dialog, signedIn: boolean): boolean {
  if (dialog.opener.kind !== "follow" || signedIn) return false;
  return dialog.notice?.kind !== "email-sent";
}

/** The parts of a click that decide whether it opens the dialog. */
export interface Click {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/**
 * A plain left click opens the dialog. A middle click, a modified click or a click already
 * handled follows the link, as does any click on the account page, which has the same forms.
 */
export function opensDialog(click: Click, pathname: string): boolean {
  if (click.defaultPrevented || click.button !== 0) return false;
  if (click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return false;
  return pathname !== "/account.html";
}

/** A click on a link to /account.html: opens the dialog instead when the click is a plain one. */
export function openFromClick(
  event: Click & { currentTarget: HTMLElement; preventDefault: () => void },
  opener: Opener,
): void {
  if (!opensDialog(event, location.pathname)) return;
  if (requestAuth(opener, event.currentTarget)) event.preventDefault();
}

/** The element Tab or Shift+Tab goes to from `index` among `count`, wrapping at the ends. */
export function tabTarget(index: number, count: number, shift: boolean): number | undefined {
  if (count === 0) return undefined;
  if (shift && index <= 0) return count - 1;
  if (!shift && index === count - 1) return 0;
  // The focus is outside the list, as when the dialog itself has it.
  if (index < 0) return 0;
  return undefined;
}
