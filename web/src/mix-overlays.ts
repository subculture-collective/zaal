import { alertQueue } from "./alert-queue.ts";
import { channelEvents, type EventGrant } from "./channel-events.ts";
import { chatConfig } from "./config.ts";
import type { Presentation } from "./presentation-state.ts";
import { drawAlerts, drawScene } from "./scene-picture.ts";

interface Snapshot {
  channel: string;
  names: boolean;
  media?: string;
  alerts?: boolean;
  items?: string[];
  scene?: Presentation;
}

export function mixOverlays(read: (grant: boolean) => Promise<Snapshot & Partial<EventGrant>>) {
  let state: Snapshot | undefined;
  let subscription: AbortController | undefined;
  let video: HTMLVideoElement | undefined;
  let image: HTMLImageElement | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let revision = 0;
  const rows = new Set<{ label: string }>();
  async function subscribe(channel: string, signal: AbortSignal) {
    const receive = alertQueue(2, (label, done) => {
      if (signal.aborted) return;
      const row = { label };
      rows.add(row);
      setTimeout(() => {
        if (!signal.aborted) {
          rows.delete(row);
          done();
        }
      }, 6000);
    });
    try {
      const client = await channelEvents(
        chatConfig(import.meta.env, "").gatewayUrl,
        (event) => {
          if (signal.aborted) return;
          if (event.type === "mix.changed") void refresh();
          else if (state?.alerts) receive(event);
        },
        async () => {
          const grant = await read(true);
          if (signal.aborted || grant.channel !== channel || !grant.token || !grant.expires_at)
            throw new Error("Mix events unavailable");
          return { channel, token: grant.token, expires_at: grant.expires_at };
        },
      );
      if (signal.aborted) return;
      signal.addEventListener("abort", () => client.disconnect());
      client.connect();
    } catch {
      if (!signal.aborted) subscription = undefined;
    }
  }
  async function refresh() {
    clearTimeout(timer);
    const request = ++revision;
    const next = await read(false).catch(() => undefined);
    if (request !== revision) return;
    if (next?.media !== state?.media) {
      image = undefined;
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
        video = undefined;
      }
      const src = next?.media;
      if (src?.startsWith("/api/media/") && /\.(mp4|webm)$/.test(src)) {
        video = document.createElement("video");
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.src = src;
        void video.play().catch(() => {});
      } else if (src?.startsWith("/api/emotes/") || src?.startsWith("/api/media/")) {
        image = new Image();
        image.src = src;
      }
    }
    if (state?.channel !== next?.channel) {
      subscription?.abort();
      subscription = undefined;
      rows.clear();
    }
    if (!next?.alerts) rows.clear();
    state = next;
    if (next && !subscription) {
      subscription = new AbortController();
      void subscribe(next.channel, subscription.signal);
    }
    timer = setTimeout(refresh, 1000);
  }
  void refresh();
  return {
    get names() {
      return state?.names;
    },
    draw(ctx: CanvasRenderingContext2D) {
      ctx.save();
      drawScene(ctx, state?.scene ?? {});
      if (video && video.readyState >= 2 && video.videoWidth) {
        const scale = 240 / Math.max(video.videoWidth, video.videoHeight);
        ctx.drawImage(video, 40, 40, video.videoWidth * scale, video.videoHeight * scale);
      }
      if (image?.complete && image.naturalWidth) {
        const scale = 240 / Math.max(image.naturalWidth, image.naturalHeight);
        ctx.drawImage(image, 40, 40, image.naturalWidth * scale, image.naturalHeight * scale);
      }
      drawAlerts(ctx, rows);
      const text = state?.items?.join("   •   ");
      if (text) {
        ctx.fillStyle = "#13579c";
        ctx.fillRect(0, 620, 1280, 60);
        ctx.fillStyle = "white";
        const width = ctx.measureText(text).width;
        ctx.fillText(text, 1280 - ((performance.now() / 12) % (1280 + width)), 660);
      }
      ctx.restore();
    },
  };
}
