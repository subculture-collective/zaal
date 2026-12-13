// The chat settings menu: a button for the chat header and the panel it opens, with the text
// size, when chat pauses, timestamps, row looks, name colours, highlight words and the list of
// hidden users. The settings are stored in web/chat/settings.ts, which every chat on the page
// reads. Moderators also get the channel's modes, set for everyone through the room, and a way to
// clear chat.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { playChime } from "../../chat/chime.ts";
import { followerChoices, followerLabel, slowChoices, slowLabel } from "../../chat/modes.ts";
import { type ChatRoom, initialChat, type RoomRules } from "../../chat/room.ts";
import {
  getSettings,
  PAUSE_MODES,
  type PauseMode,
  parseWords,
  type ChatSettings as Settings,
  subscribeSettings,
  TEXT_SIZES,
  type TextSize,
  updateSettings,
} from "../../chat/settings.ts";
import { SHORTCUTS, stepTextSize } from "../../chat/shortcuts.ts";
import { useChatRules } from "../chat-rules.ts";
import "../styles/chat.css";
import { useChatShortcuts } from "./useChatShortcuts.ts";

const FLAGS: { name: "timestamps" | "compact" | "striped" | "colors"; label: string }[] = [
  { name: "timestamps", label: "Show timestamps" },
  { name: "compact", label: "Compact rows" },
  { name: "striped", label: "Alternate row backgrounds" },
  { name: "colors", label: "Name colours" },
];

const SIZES: Record<TextSize, string> = { small: "Small", medium: "Medium", large: "Large" };
const PAUSES: Record<PauseMode, string> = { hover: "On hover", scroll: "On scroll" };

/** `room` is the chat beside the menu, once it has joined; none leaves out the channel modes. */
export function ChatSettings({ room }: { room?: ChatRoom | null }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useChatShortcuts({
    settings: () => setOpen((now) => !now),
    larger: () => updateSettings({ textSize: stepTextSize(getSettings().textSize, 1) }),
    smaller: () => updateSettings({ textSize: stepTextSize(getSettings().textSize, -1) }),
  });

  // Escape closes the panel and gives the focus back; so does a press outside it.
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const press = (event: PointerEvent) => {
      const inside = (element: Element | null) => element?.contains(event.target as Node);
      if (!inside(panel.current) && !inside(button.current)) setOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", press);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", press);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="chat-settings-button"
        aria-label="Chat settings"
        title="Chat settings (s)"
        aria-keyshortcuts="s"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M4 7h8M18 7h2M4 17h2M12 17h8" />
          <circle cx="15" cy="7" r="2.5" />
          <circle cx="9" cy="17" r="2.5" />
        </svg>
      </button>
      {open && (
        <SettingsPanel
          id={id}
          panel={panel}
          room={room ?? null}
          // The card gives the focus back to what had it, which must outlive the menu.
          showRules={(show) => {
            setOpen(false);
            button.current?.focus();
            show();
          }}
        />
      )}
    </>
  );
}

function SettingsPanel({
  id,
  panel,
  room,
  showRules,
}: {
  id: string;
  panel: React.RefObject<HTMLDivElement | null>;
  room: ChatRoom | null;
  showRules: (show: () => void) => void;
}) {
  const settings = useSyncExternalStore(subscribeSettings, getSettings);
  const { room: rules } = useSyncExternalStore(
    room?.subscribe ?? noUpdates,
    room?.getState ?? (() => initialChat),
  );
  const chatRules = useChatRules(room?.config.channel);
  const hint = useId();
  const moderator = room !== null && rules.moderator;
  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-label="Chat settings"
      className="chat-settings-panel"
    >
      {moderator && settings.modes && <ChannelModes room={room} rules={rules} />}
      {chatRules.rules && (
        <button
          type="button"
          className="chat-settings-rules"
          onClick={() => showRules(chatRules.show)}
        >
          Chat rules
        </button>
      )}
      <label>
        Text size
        <select
          value={settings.textSize}
          onChange={(event) => updateSettings({ textSize: event.target.value as TextSize })}
        >
          {TEXT_SIZES.map((size) => (
            <option key={size} value={size}>
              {SIZES[size]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Pause chat
        <select
          value={settings.pause}
          onChange={(event) => updateSettings({ pause: event.target.value as PauseMode })}
        >
          {PAUSE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {PAUSES[mode]}
            </option>
          ))}
        </select>
      </label>
      {FLAGS.map(({ name, label }) => (
        <label key={name} className="chat-settings-flag">
          <input
            type="checkbox"
            checked={settings[name]}
            onChange={(event) => updateSettings({ [name]: event.target.checked })}
          />
          {label}
        </label>
      ))}
      <label className="chat-settings-flag">
        <input
          type="checkbox"
          checked={settings.mentionSound}
          onChange={(event) => {
            updateSettings({ mentionSound: event.target.checked });
            // The click lets the browser start audio, and tells the viewer what to expect.
            if (event.target.checked) playChime(true);
          }}
        />
        Sound for mentions while this tab is hidden
      </label>
      <label>
        Highlight words
        <input
          type="text"
          aria-describedby={hint}
          autoComplete="off"
          defaultValue={settings.words.join(", ")}
          onChange={(event) => updateSettings({ words: parseWords(event.target.value) })}
        />
      </label>
      <p id={hint} className="chat-settings-hint">
        Separate words with commas. A message with one is highlighted like a mention.
      </p>
      <HiddenUsers settings={settings} />
      {moderator && (
        <label className="chat-settings-flag chat-settings-modes">
          <input
            type="checkbox"
            checked={settings.modes}
            onChange={(event) => updateSettings({ modes: event.target.checked })}
          />
          Show channel modes
        </label>
      )}
      <Shortcuts />
    </div>
  );
}

const noUpdates = () => () => {};

// The followers-only select's value for off; its other values are follow ages in seconds.
const FOLLOWERS_OFF = -1;

/** The chat's keyboard shortcuts, from web/chat/shortcuts.ts. */
function Shortcuts() {
  const heading = useId();
  return (
    <section aria-labelledby={heading}>
      <h3 id={heading}>Keyboard shortcuts</h3>
      <dl className="chat-settings-keys">
        {SHORTCUTS.map(({ action, keys, label }) => (
          <div key={action}>
            <dt>
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <p className="chat-settings-hint">
        They work anywhere on the page except in a text box or a dialog.
      </p>
    </section>
  );
}

/**
 * Slow mode, followers-only chat, link holding and emote-only chat, for everyone in the channel. Each shows the room's value and
 * changes it at once; the room hears of the change from the channel like everyone else, and a
 * refusal shows in the chat's status line.
 */
function ChannelModes({ room, rules }: { room: ChatRoom; rules: RoomRules }) {
  const heading = useId();
  const act = (...args: Parameters<ChatRoom["moderate"]>) => {
    room.moderate(...args).catch(() => {});
  };
  return (
    <section aria-labelledby={heading} className="chat-settings-channel">
      <h3 id={heading}>Channel modes</h3>
      <label>
        Slow mode
        <select
          value={rules.slowSeconds}
          onChange={(event) => act("slow", { seconds: Number(event.target.value) })}
        >
          {slowChoices(rules.slowSeconds).map((seconds) => (
            <option key={seconds} value={seconds}>
              {slowLabel(seconds)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Followers-only
        <select
          value={rules.followersOnly ? rules.followersSeconds : FOLLOWERS_OFF}
          onChange={(event) => {
            const seconds = Number(event.target.value);
            act("followers", { on: seconds !== FOLLOWERS_OFF, seconds: Math.max(0, seconds) });
          }}
        >
          <option value={FOLLOWERS_OFF}>Off</option>
          {followerChoices(rules.followersOnly ? rules.followersSeconds : FOLLOWERS_OFF).map(
            (seconds) => (
              <option key={seconds} value={seconds}>
                {followerLabel(seconds)}
              </option>
            ),
          )}
        </select>
      </label>
      <label className="chat-settings-flag">
        <input
          type="checkbox"
          checked={rules.holdLinks}
          onChange={(event) => act("links", { hold: event.target.checked })}
        />
        Hold links for review
      </label>
      <label className="chat-settings-flag">
        <input
          type="checkbox"
          checked={rules.emoteOnly}
          onChange={(event) => act("emoteonly", { on: event.target.checked })}
        />
        Emote-only chat
      </label>
      <ClearChat onClear={() => act("clear", {})} />
    </section>
  );
}

/** Clears chat for everyone, after the moderator confirms. */
function ClearChat({ onClear }: { onClear: () => void }) {
  const [asking, setAsking] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // The focus moves to the question and back, as each replaces the other.
  useEffect(() => {
    if (asking) confirm.current?.focus();
    else if (asked.current) start.current?.focus();
    asked.current = asking;
  }, [asking]);
  if (!asking) {
    return (
      <button ref={start} type="button" className="btn chat-clear" onClick={() => setAsking(true)}>
        Clear chat
      </button>
    );
  }
  return (
    <fieldset className="chat-clear-confirm">
      <legend>Clear chat for everyone? The overlay empties too.</legend>
      <button
        ref={confirm}
        type="button"
        className="btn fill chat-clear"
        onClick={() => {
          onClear();
          setAsking(false);
        }}
      >
        Clear
      </button>
      <button type="button" className="btn" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </fieldset>
  );
}

/** The users whose messages the viewer hid, each with a way to show them again. */
function HiddenUsers({ settings }: { settings: Settings }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading}>
      <h3 id={heading}>Hidden users</h3>
      {settings.hidden.length === 0 ? (
        <p className="chat-settings-hint">No one is hidden.</p>
      ) : (
        <ul>
          {settings.hidden.map((user) => (
            <li key={user.id} className="chat-settings-user">
              <span>{user.name}</span>
              <button
                type="button"
                aria-label={`Show messages from ${user.name} again`}
                onClick={() =>
                  updateSettings({
                    hidden: settings.hidden.filter((other) => other.id !== user.id),
                  })
                }
              >
                Show
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
