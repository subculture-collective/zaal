// Follow on a channel's card, header and watch page. One click follows and shows at once; then it
// reads Following and opens a menu to unfollow, with a bell beside it for notifications. Signed
// out, it opens the sign-in dialog and follows after. A refusal and Undo show in FollowNotice.
import "../styles/follow.css";
import { useEffect, useState } from "react";
import { getFollowAlerts, setFollowAlerts } from "../follow-alerts.ts";
import { isFollowing, type Seed } from "../follows.ts";
import { NotifyMenu } from "./NotifyMenu.tsx";
import { useFollows } from "./useFollows.ts";
import { useMenu } from "./useMenu.ts";

export function FollowButton({ channel, live = false }: { channel: Seed; live?: boolean }) {
  const [state, store] = useFollows();
  const menu = useMenu();
  const privacy = useMenu();
  const [saved, setSaved] = useState(true);
  const [choice, setChoice] = useState<boolean>();
  const [error, setError] = useState("");
  const following = isFollowing(state.channels, channel.broadcast);
  useEffect(() => {
    let current = true;
    void getFollowAlerts()
      .then(({ show_name }) => {
        if (current) setSaved(show_name);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  const follow = async () => {
    privacy.setOpen(false);
    // Only a deliberate edit writes the setting, so a late card cannot replace a viewer's choice.
    if (choice === true && state.status === "ready") {
      try {
        await setFollowAlerts(true);
      } catch {
        setError("Could not save your alert-name choice. Your follow was not changed.");
        return;
      }
    }
    await store.follow({ ...channel, live, ...(choice === false ? { hideName: true } : {}) });
  };
  // One button in both states, so keyboard focus stays on it when the click changes it.
  return (
    <div className="follow-actions" ref={privacy.root}>
      <div className="follow-menu" ref={menu.root}>
        <button
          ref={menu.button}
          type="button"
          className={following ? "btn follow-button" : "btn fill follow-button"}
          disabled={state.status === "loading"}
          aria-label={following ? `Following ${channel.name}` : `Follow ${channel.name}`}
          aria-haspopup={following ? "menu" : undefined}
          aria-expanded={following ? menu.open : undefined}
          onClick={() => {
            if (following) menu.setOpen(!menu.open);
            else void follow();
          }}
        >
          {following ? "Following" : "Follow"}
        </button>
        {following && menu.open && (
          <div className="account-menu" role="menu" aria-label={`Following ${channel.name}`}>
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                menu.setOpen(false);
                void store.unfollow(channel.broadcast);
              }}
            >
              Unfollow
            </button>
          </div>
        )}
      </div>
      {!following && state.status !== "loading" && (
        <div className="follow-privacy">
          <button
            ref={privacy.button}
            type="button"
            className="btn follow-privacy-button"
            title="Alert privacy"
            aria-haspopup="dialog"
            aria-expanded={privacy.open}
            onClick={() => privacy.setOpen(!privacy.open)}
          >
            <span className="sr">Alert privacy</span>
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5Z" />
              <path d="m8 11 3 3 5-6" />
            </svg>
          </button>
          {privacy.open && (
            <div
              className="account-menu follow-privacy-menu"
              role="dialog"
              aria-label="Follow alert privacy"
            >
              <label className="follow-alert-name">
                <input
                  type="checkbox"
                  checked={choice ?? saved}
                  onChange={(event) => {
                    setChoice(event.currentTarget.checked);
                    setError("");
                  }}
                />
                Show my name in stream alerts and follower lists
              </label>
            </div>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {following && <NotifyMenu broadcast={channel.broadcast} name={channel.name} />}
    </div>
  );
}
