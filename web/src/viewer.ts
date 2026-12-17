// Who is signed in, for the page: the account's name and role from /api/me, or nobody.
import { api, type User } from "./account-api.ts";

/** Pages tell the top bar to ask again after they sign someone in or out. */
export const sessionChanged = "zaal-session-changed";

let pending: Promise<User> | undefined;

export function invalidateViewer() {
  pending = undefined;
}

// Drop the old request before any component asks about the new session.
if (typeof window !== "undefined") {
  window.addEventListener(sessionChanged, invalidateViewer, { capture: true });
}

/** Share only overlapping reads. The account page needs the original API errors. */
export function readViewer(): Promise<User> {
  if (pending) return pending;
  const request = api<User>("GET", "/api/me").finally(() => {
    if (pending === request) pending = undefined;
  });
  pending = request;
  return request;
}

/** The signed-in account, or null when signed out or when the control plane cannot be reached. */
export async function loadViewer(): Promise<User | null> {
  try {
    return await readViewer();
  } catch {
    return null;
  }
}

/** Ignore replies from a previous session or after unmount. */
export function watchViewer(show: (user: User | null) => void, events: EventTarget = window) {
  let revision = 0;
  function refresh(event?: Event) {
    if (event) show(null);
    const current = ++revision;
    void loadViewer().then((user) => {
      if (current === revision) show(user);
    });
  }
  events.addEventListener(sessionChanged, refresh);
  refresh();
  return () => {
    revision++;
    events.removeEventListener(sessionChanged, refresh);
  };
}
