// What the streamer can lay over the picture of a browser stream: the chat, and alerts. They are
// drawn into the picture, so viewers and recordings have them too.

import { emojiByShortcode, hasShortcode, subscribeEmoji } from "../../chat/emoji.ts";
import { watchEmotes } from "../../chat/emotes.ts";
import { onPicture } from "../../chat/overlay.ts";
import { ChatRoom } from "../../chat/room.ts";
import { tokenize } from "../../chat/tokens.ts";
import { api } from "../account-api.ts";
import { alertQueue } from "../alert-queue.ts";
import { type AlertSettings, defaultAlerts } from "../alert-settings.ts";
import { channelEvents } from "../channel-events.ts";
import { channelOfStream } from "../channel-info.ts";
import { chatConfig } from "../config.ts";
import type { Emote } from "../emotes.ts";
import { pollResults } from "../poll-results.ts";
import { type AlertRow, drawAlerts } from "../scene-picture.ts";
import type { Overlay } from "./pictures.ts";
import type { OverlayKind } from "./state.ts";
import { type Piece, wrap } from "./wrap.ts";

export function openOverlay(kind: OverlayKind, broadcast: string): Overlay {
  return kind === "chat" ? chat(broadcast) : alerts(broadcast);
}

const FONT = "22px system-ui";
const NAME_FONT = `bold ${FONT}`;
const ROW = 30;
const WIDTH = 440;
/** The chat takes a third of the picture's height, and one message at most half of that. */
const ROWS = 8;
const ROWS_EACH = 4;
/** The names' colours in the dark theme (styles/zaal.css), which read on any picture. */
const NAMES: Record<string, string> = {
  red: "#ffaaa0",
  orange: "#ffb86b",
  gold: "#e8cc52",
  green: "#98d77a",
  teal: "#5fdcc2",
  cyan: "#6fd6f2",
  blue: "#a3c8ff",
  indigo: "#c4c1ff",
  purple: "#e6b8f8",
  pink: "#ffadd4",
};

interface Word extends Piece {
  text: string;
  /** Only a name has one. */
  color?: string;
  image?: HTMLImageElement;
}

/** The newest messages, in the bottom left corner. */
function chat(broadcast: string): Overlay {
  const config = chatConfig(import.meta.env, `?broadcast=${encodeURIComponent(broadcast)}`);
  const room = new ChatRoom(config, { guest: true });
  const ruler = new OffscreenCanvas(1, 1).getContext("2d");
  const images = new Map<string, HTMLImageElement>();
  let emotes: ReadonlyMap<string, Emote> | undefined;
  let rows: Word[][] = [];
  let stopEmoji = () => {};

  const word = (text: string, color?: string): Word => {
    if (ruler) ruler.font = color ? NAME_FONT : FONT;
    return { text, color, width: ruler?.measureText(text).width ?? 0 };
  };
  const picture = ({ code, url, width, height }: Emote): Word => {
    let image = images.get(url);
    if (!image) {
      image = new Image();
      // Without this, an image from elsewhere would lock the canvas and end the stream's picture.
      image.crossOrigin = "anonymous";
      image.src = url;
      images.set(url, image);
    }
    return { text: code, image, width: (ROW * width) / height };
  };
  /** In parts of at most half a row: an address, or a sentence without spaces, is often longer. */
  const parts = (text: string): Word[] => {
    const whole = word(text);
    const letters = Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);
    if (whole.width <= WIDTH / 2 || letters.length < 2) return [whole];
    const half = Math.ceil(letters.length / 2);
    return [letters.slice(0, half), letters.slice(half)].flatMap((part) => parts(part.join("")));
  };
  const words = (text: string): Word[] =>
    tokenize(text, { emoji: emojiByShortcode(), emotes }).flatMap((token) => {
      if (token.kind === "emote") return [picture(token.emote)];
      if (token.kind === "emoji") return [word(token.emoji)];
      return (token.text.match(/\S+\s*|\s+/g) ?? []).flatMap(parts);
    });
  const layOut = () => {
    rows = [];
    const lines = room.getState().lines.filter(onPicture).slice(-ROWS);
    for (const line of lines.reverse()) {
      if (hasShortcode(line.text)) stopEmoji = subscribeEmoji(layOut);
      const name = word(`${line.user}: `, NAMES[line.color] ?? "white");
      const message = wrap([name, ...words(line.text)], WIDTH);
      if (message.length > ROWS_EACH) {
        message.length = ROWS_EACH;
        message[ROWS_EACH - 1].push(word("…"));
      }
      if (rows.length + message.length > ROWS) return;
      rows.unshift(...message);
    }
  };
  room.subscribe(layOut);
  const stopEmotes = watchEmotes(config.channel, (loaded) => {
    emotes = loaded;
    layOut();
  });
  void room.start();

  return {
    draw(ctx, _width, height) {
      ctx.textAlign = "left";
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgb(0 0 0 / 80%)";
      let y = height - 24 - (rows.length - 1) * ROW;
      for (const row of rows) {
        let x = 24;
        for (const { text, color, image, width } of row) {
          if (image?.naturalWidth) {
            ctx.drawImage(image, x, y - 23, width, ROW);
          } else {
            ctx.font = color ? NAME_FONT : FONT;
            ctx.fillStyle = color ?? "white";
            const most = image ? width : WIDTH;
            ctx.strokeText(text, x, y, most);
            ctx.fillText(text, x, y, most);
          }
          x += width;
        }
        y += ROW;
      }
    },
    close() {
      stopEmoji();
      stopEmotes();
      room.stop();
    },
  };
}

/** How long to wait before asking again for a connection that was refused. */
const RETRY_MS = 5_000;

/** The channel's alerts in the top right corner, in the words and colours the streamer chose. */
function alerts(broadcast: string): Overlay {
  const rows = new Set<AlertRow>();
  let settings: AlertSettings = defaultAlerts;
  let disconnect = () => {};
  let closed = false;
  const receive = alertQueue(
    2,
    (label, done, seconds, { style }) => {
      const row = { label, color: style.color, background: style.background };
      rows.add(row);
      setTimeout(() => {
        rows.delete(row);
        done();
      }, seconds * 1000);
    },
    () => settings,
  );
  const polls = pollResults(receive);

  async function readSettings() {
    // Without an answer the last ones stay: an alert with old settings beats none.
    const answer = await api<{ alerts?: AlertSettings }>("GET", "/api/channel/alerts").catch(
      () => undefined,
    );
    if (closed) return;
    settings = answer?.alerts ?? settings;
    polls.watch(settings.poll.enabled ? (channelOfStream(broadcast) ?? "") : "");
  }
  async function connect() {
    try {
      const client = await channelEvents(chatConfig(import.meta.env, "").gatewayUrl, (event) => {
        if (event.type === "alerts.changed") void readSettings();
        else if (event.type === "poll") polls.refresh();
        else receive(event);
      });
      if (closed) return;
      disconnect = () => client.disconnect();
      // Read again after a reconnect, in case a change was missed.
      client.on("connected", () => void readSettings());
      client.connect();
    } catch {
      if (!closed) setTimeout(() => void connect(), RETRY_MS);
    }
  }
  void readSettings().then(connect);

  return {
    draw: (ctx, width) => drawAlerts(ctx, rows, width),
    close() {
      closed = true;
      disconnect();
      polls.watch("");
    },
  };
}
