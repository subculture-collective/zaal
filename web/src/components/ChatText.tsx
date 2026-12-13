// A chat message's text, with links, mentions, emoji and emotes made from web/chat/tokens.ts, as
// the log and a user's card show it. Text is only ever rendered as text.
import { useSyncExternalStore } from "react";
import type { CardTarget } from "../../chat/card.ts";
import { emojiByShortcode, hasShortcode, subscribeEmoji } from "../../chat/emoji.ts";
import { tokenize } from "../../chat/tokens.ts";
import type { Emote } from "../emotes.ts";
import { ChatEmote } from "./ChatEmote.tsx";

interface Props {
  text: string;
  /** The channel's emotes by code, once read. */
  emotes: ReadonlyMap<string, Emote> | undefined;
  /** Opens a user's card beside a mention; without it a mention is plain text. */
  onUser?: (target: CardTarget, anchor: HTMLElement) => void;
}

/** For text that needs no catalogue, so that it does not fetch it. */
const noEmoji = () => () => {};

export function ChatText({ text, emotes, onUser }: Props) {
  const emoji = useSyncExternalStore(
    hasShortcode(text) ? subscribeEmoji : noEmoji,
    emojiByShortcode,
  );
  return (
    <span className="chat-text">
      {tokenize(text, { emoji, emotes }).map((token, index) => {
        const key = `${index}`;
        if (token.kind === "link") {
          return (
            <a key={key} href={token.href} target="_blank" rel="noopener noreferrer nofollow">
              {token.text}
            </a>
          );
        }
        if (token.kind === "mention") {
          if (!onUser) {
            return (
              <span key={key} className="chat-mention">
                {token.text}
              </span>
            );
          }
          return (
            <button
              key={key}
              type="button"
              className="chat-mention"
              aria-haspopup="dialog"
              onClick={(event) => onUser({ name: token.name }, event.currentTarget)}
            >
              {token.text}
            </button>
          );
        }
        if (token.kind === "emoji") {
          return (
            <span key={key} title={token.text}>
              {token.emoji}
            </span>
          );
        }
        if (token.kind === "emote") return <ChatEmote key={key} emote={token.emote} />;
        return token.text;
      })}
    </span>
  );
}
