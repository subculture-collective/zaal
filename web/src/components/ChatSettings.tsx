// The chat settings menu: a button for the chat header and the panel it opens. The panel lists
// groups, each with its current value: Appearance (a preview line, text size, timestamps and their
// hour cycle, badges, emote animations, link previews, row looks and name colours), when chat
// pauses, mentions (the sound and highlight words), hidden users and the keyboard shortcuts. A
// group opens in place of the list, with a back arrow. The settings are stored in
// web/chat/settings.ts, which every chat on the page reads. Moderators also get a Channel modes
// group, set for everyone through the room, with a way to clear chat.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { playChime } from "../../chat/chime.ts";
import { clockHours } from "../../chat/clock.ts";
import { logClasses } from "../../chat/log-classes.ts";
import {
  DELAY_MODES,
  followerChoices,
  followerLabel,
  slowChoices,
  slowLabel,
} from "../../chat/modes.ts";
import { type ChatRoom, initialChat, type RoomRules } from "../../chat/room.ts";
import {
  CLOCKS,
  type Clock,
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
import { sampleEmote } from "../sample-emote.ts";
import "../styles/chat.css";
import { ChannelTools } from "./ChannelTools.tsx";
import { useEmoteAnimations } from "./ChatEmote.tsx";
import { ChatName } from "./ChatName.tsx";
import { ChatTime } from "./ChatRow.tsx";
import { ChatText } from "./ChatText.tsx";
import { useChatShortcuts } from "./useChatShortcuts.ts";

type FlagName =
  | "timestamps"
  | "badges"
  | "compact"
  | "striped"
  | "colors"
  | "linkPreviews"
  | "predictions";

const SIZES: Record<TextSize, string> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
  xlarge: "Extra large",
};
const PAUSES: Record<PauseMode, string> = { hover: "On hover", scroll: "On scroll" };

type Group = "appearance" | "pause" | "mentions" | "hidden" | "shortcuts" | "modes" | "tools";
const TITLES: Record<Group, string> = {
  appearance: "Appearance",
  pause: "Pause chat",
  mentions: "Mentions",
  hidden: "Hidden users",
  shortcuts: "Keyboard shortcuts",
  modes: "Channel modes",
  tools: "Channel tools",
};

/** What the Clock select offers: the browser's cycle, named, or one of the two. */
function clockLabel(clock: Clock): string {
  return clock === "auto" ? `Browser default (${clockHours(clock)}-hour)` : `${clock}-hour`;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The value each group's row shows, so that a viewer sees the state without opening it. */
function summary(group: Group, settings: Settings, rules: RoomRules): string {
  switch (group) {
    case "appearance":
      return `${SIZES[settings.textSize]}, ${
        settings.timestamps ? `${clockHours(settings.clock)}-hour` : "no timestamps"
      }`;
    case "pause":
      return PAUSES[settings.pause];
    case "mentions":
      return `${settings.mentionSound ? "Sound on" : "Sound off"}, ${
        settings.words.length === 0 ? "no words" : plural(settings.words.length, "word")
      }`;
    case "hidden":
      return settings.hidden.length === 0 ? "No one" : `${settings.hidden.length} hidden`;
    case "tools":
      return "Timers, counters and quotes";
    case "modes": {
      const on = [
        rules.slowSeconds > 0 && `slow ${slowLabel(rules.slowSeconds)}`,
        rules.followersOnly && "followers-only",
        rules.holdLinks && "links held",
        rules.emoteOnly && "emote-only",
        rules.delaySeconds > 0 && `delay ${slowLabel(rules.delaySeconds)}`,
      ].filter(Boolean);
      return on.length === 0 ? "All off" : on.join(", ");
    }
    case "shortcuts":
      return "";
  }
}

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
  const { room: rules, viewer } = useSyncExternalStore(
    room?.subscribe ?? noUpdates,
    room?.getState ?? (() => initialChat),
  );
  const chatRules = useChatRules(room?.config.channel);
  const moderator = room !== null && rules.moderator;
  const showModes = moderator && settings.modes;
  const owner = viewer && room?.config.channel === `chat:${viewer.toLowerCase()}.hang`;

  // The open group, or none for the list. The focus goes to the group's back button as it opens,
  // and back to its row as it closes.
  const [opened, setOpened] = useState<Group | null>(null);
  const group = opened === "modes" && !showModes ? null : opened;
  const back = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<Group, HTMLButtonElement>());
  const cameFrom = useRef<Group | null>(null);
  useEffect(() => {
    if (group) back.current?.focus();
    else if (cameFrom.current) rows.current.get(cameFrom.current)?.focus();
    cameFrom.current = null;
  }, [group]);

  const groups: Group[] = [
    ...(owner ? (["tools"] as const) : []),
    ...(showModes ? (["modes"] as const) : []),
    "appearance",
    "pause",
    "mentions",
    "hidden",
    "shortcuts",
  ];

  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-label="Chat settings"
      className="chat-settings-panel"
    >
      {group ? (
        <GroupView
          group={group}
          back={back}
          close={() => {
            cameFrom.current = group;
            setOpened(null);
          }}
        >
          {group === "appearance" && <Appearance settings={settings} />}
          {group === "pause" && <Pause settings={settings} />}
          {group === "mentions" && <Mentions settings={settings} />}
          {group === "hidden" && <HiddenUsers settings={settings} />}
          {group === "shortcuts" && <Shortcuts />}
          {group === "tools" && room && owner && (
            <ChannelTools key={room.config.channel} room={room} />
          )}
          {group === "modes" && room && <ChannelModes room={room} rules={rules} />}
        </GroupView>
      ) : (
        <>
          {chatRules.rules && (
            <button
              type="button"
              className="chat-settings-row chat-settings-rules"
              onClick={() => showRules(chatRules.show)}
            >
              Chat rules
            </button>
          )}
          {groups.map((name) => (
            <button
              key={name}
              ref={(element) => {
                if (element) rows.current.set(name, element);
                else rows.current.delete(name);
              }}
              type="button"
              className="chat-settings-row"
              onClick={() => setOpened(name)}
            >
              <span>{TITLES[name]}</span>{" "}
              <span className="chat-settings-value">{summary(name, settings, rules)}</span>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M6 3l5 5-5 5" />
              </svg>
            </button>
          ))}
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
        </>
      )}
    </div>
  );
}

/** A group's header, with the arrow back to the list, above its settings. */
function GroupView({
  group,
  back,
  close,
  children,
}: {
  group: Group;
  back: React.RefObject<HTMLButtonElement | null>;
  close: () => void;
  children: React.ReactNode;
}) {
  const heading = useId();
  return (
    <div className="chat-settings-group">
      <header className="chat-settings-head">
        <button
          ref={back}
          type="button"
          className="chat-settings-back"
          aria-label="Back to chat settings"
          aria-describedby={heading}
          onClick={close}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M10 3L5 8l5 5" />
          </svg>
        </button>
        <h3 id={heading}>{TITLES[group]}</h3>
      </header>
      {children}
    </div>
  );
}

/** What a message looks like under the settings, drawn like a row of the log. */
const SAMPLE_TIME = new Date(2026, 11, 12, 18, 53, 20).getTime();
const SAMPLE_EMOTES = new Map([[sampleEmote.code, sampleEmote]]);

function Preview({ settings }: { settings: Settings }) {
  return (
    <figure aria-label="Preview" className={`chat-settings-preview ${logClasses(settings)}`}>
      <ChatTime ms={SAMPLE_TIME} clock={settings.clock} />{" "}
      <ChatName user="Sam" color="teal" badges={["moderator"]} />:{" "}
      <ChatText text={`Hi there! ${sampleEmote.code}`} emotes={SAMPLE_EMOTES} />
    </figure>
  );
}

function Appearance({ settings }: { settings: Settings }) {
  const animated = useEmoteAnimations();
  return (
    <>
      <Preview settings={settings} />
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
      <Flag name="timestamps" label="Show timestamps" settings={settings} />
      <label>
        Time format
        <select
          value={settings.clock}
          onChange={(event) => updateSettings({ clock: event.target.value as Clock })}
        >
          {CLOCKS.map((clock) => (
            <option key={clock} value={clock}>
              {clockLabel(clock)}
            </option>
          ))}
        </select>
      </label>
      <Flag name="badges" label="Show badges" settings={settings} />
      <Flag name="colors" label="Name colours" settings={settings} />
      <label className="chat-settings-flag">
        <input
          type="checkbox"
          checked={animated}
          onChange={(event) => updateSettings({ emoteAnimations: event.target.checked })}
        />
        Animate emotes
      </label>
      <Flag name="compact" label="Compact rows" settings={settings} />
      <Flag name="striped" label="Alternate row backgrounds" settings={settings} />
      <Flag name="predictions" label="Show predictions" settings={settings} />
      <Flag name="linkPreviews" label="Link previews" settings={settings} />
    </>
  );
}

function Flag({ name, label, settings }: { name: FlagName; label: string; settings: Settings }) {
  return (
    <label className="chat-settings-flag">
      <input
        type="checkbox"
        checked={settings[name]}
        onChange={(event) => updateSettings({ [name]: event.target.checked })}
      />
      {label}
    </label>
  );
}

function Pause({ settings }: { settings: Settings }) {
  return (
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
  );
}

function Mentions({ settings }: { settings: Settings }) {
  const hint = useId();
  return (
    <>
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
    </>
  );
}

const noUpdates = () => () => {};

// The followers-only select's value for off; its other values are follow ages in seconds.
const FOLLOWERS_OFF = -1;

/** The chat's keyboard shortcuts, from web/chat/shortcuts.ts. */
function Shortcuts() {
  return (
    <>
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
    </>
  );
}

/**
 * Slow mode, followers-only chat, link holding, emote-only chat and the chat delay, for everyone
 * in the channel. Each shows the room's value and changes it at once; the room hears of the change from the channel like everyone else, and a
 * refusal shows in the chat's status line.
 */
function ChannelModes({ room, rules }: { room: ChatRoom; rules: RoomRules }) {
  const act = (...args: Parameters<ChatRoom["moderate"]>) => {
    room.moderate(...args).catch(() => {});
  };
  return (
    <>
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
      <label>
        Chat delay
        <select
          value={rules.delaySeconds}
          onChange={(event) => act("delay", { seconds: Number(event.target.value) })}
        >
          {DELAY_MODES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {slowLabel(seconds)}
            </option>
          ))}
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
    </>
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
  return (
    <>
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
    </>
  );
}
