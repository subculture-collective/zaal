// Clip, in the player's control bar: a pill with the shortcut in its tooltip, as on Twitch.
// Signed out it says "Sign in to clip" and takes the viewer to sign in, like the chat box.

export interface ClipBar {
  /** Undefined until the page knows; nothing shows until then. */
  signedIn: boolean | undefined;
  /** "Clip the last 30 s" live, "Clip from here" on a recording. */
  label: string;
  busy: boolean;
  onClip: () => void;
}

export function ClipControl({ signedIn, label, busy, onClip }: ClipBar) {
  if (signedIn === undefined) return null;
  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M4 10h16v9H4zM4 10l1.5-4.5 14 3L18.5 10M8.5 6.8 7.3 10m5-2.4L11.1 10.8"
        className="stroke"
      />
    </svg>
  );
  if (!signedIn) {
    return (
      <a className="player-button player-pill" href="/account.html">
        {icon}
        <span>Sign in to clip</span>
      </a>
    );
  }
  return (
    <button
      type="button"
      className="player-button player-pill"
      aria-label={label}
      aria-keyshortcuts="Alt+X"
      title={`${label} (Alt+X)`}
      disabled={busy}
      onClick={onClip}
    >
      {icon}
      <span aria-hidden="true">Clip</span>
    </button>
  );
}
