// The MoQ engine. This is the only file that knows @moq/watch, so a version bump
// of the wrapped player is made here. See README.md for what the engine does.
import * as Watch from "@moq/watch";
import { decodesAv1InHardware, playableSoFar } from "./av1.ts";
import { frameWallClock } from "./clock.ts";
import { dialCause, permissionDenied, watchDials, watchPermission } from "./dial.ts";
import type { EngineFactory, RelayGrant, RelayLoss, Rung } from "./player.ts";
import { renewDelay, retryDelay } from "./renew.ts";
import { overdueDownswitch, shownRung } from "./rungs.ts";
import { freeze } from "./still.ts";

const RUNG_INTERVAL_MS = 100;
const LATENCY_INTERVAL_MS = 500;
const DOWNSWITCH_PATIENCE_MS = 2000;
const VISIBLE_MARGIN = "20%";
// A picture that should be moving and has not for this long has stalled.
const STALL_MS = 500;
// How long a renewed connection may take to see the broadcast before the player switches anyway.
const HANDOVER_TIMEOUT_MS = 5000;
// How long a relay that stopped sending has to answer a new connection, and a faster one to show
// that it has the broadcast. A dead one says nothing for about 10 s, until QUIC's idle timeout, and
// the player starts LL-HLS 2 s into a stall.
const ANSWER_MS = 1500;
// How long the engine remembers in its delay that frames came late. In a simulation of its
// estimate, five stalls of 0.9 s kept the delay at 0.9 s for up to 50 s.
const LATE_MS = 60_000;

export const moqEngine: EngineFactory = (container, options, emit) => {
  const { Effect, Signal } = Watch.Signals;
  watchDials();
  watchPermission();

  const canvas = document.createElement("canvas");
  // 16:9 until the first picture sizes it. The engine caps the rung by the size
  // shown, and a canvas's default 2:1 would rule out a rung that fits.
  canvas.width = 16;
  canvas.height = 9;
  canvas.style.cssText = "display: block; width: 100%; height: auto";
  container.append(canvas);

  const signals = new Effect();
  // The connection the player reads from. A renewed token gets a new connection, which takes
  // over once it can see the broadcast; see README.md.
  const active = new Signal<Watch.Net.Connection | undefined>(undefined);
  const origin = signals.computed((effect) => {
    const connection = effect.get(active);
    return connection && effect.get(connection.origin);
  });
  const paused = new Signal(false);
  const muted = new Signal(options.muted);
  const volume = new Signal(options.volume);
  const visible = new Signal<Watch.Video.Visible>(VISIBLE_MARGIN);
  const target = new Signal<Watch.Video.Target | undefined>(undefined);
  // Out of sight, the engine stops downloading video unless a floating window shows the picture.
  let keepDrawing = false;
  const visibility = (): Watch.Video.Visible => (keepDrawing ? "always" : VISIBLE_MARGIN);
  let pinned: Watch.Video.Target | undefined;
  let automaticTarget: Watch.Video.Target | undefined;
  // Mostly the engine's own "auto" delay, which it sizes from how late frames arrive. Audio that falls
  // behind plays faster until it catches up (the engine's time stretch) instead of skipping, so a
  // burst from the publisher no longer pops or stalls the picture (#150). The engine also starts
  // its clock again when another publisher takes the broadcast over, such as the Stage mix (#136).
  // Canvas 2D, as before; the engine's default would try WebGPU first.
  const delay = new Signal<Watch.Delay>("auto");
  let delayTimer: ReturnType<typeof setTimeout> | undefined;
  const setDelay = (value: Watch.Delay) => {
    clearTimeout(delayTimer);
    delay.set(value);
    if (value !== "auto") delayTimer = setTimeout(() => delay.set("auto"), LATE_MS);
  };
  const viewers = signals.computed((effect) => {
    const connection = effect.get(active);
    return connection && effect.get(connection.viewers);
  });
  // The engine would take any rung the browser can decode at all, so it is handed the catalog
  // without the ones this browser should not play. A catalog that lists AV1 waits for the
  // browser's answer; any other is handed on at once.
  const name = Watch.Net.Path.from(options.broadcast);
  const published = new Watch.Broadcast({ origin, name });
  signals.cleanup(() => published.close());
  const av1 = new Signal<boolean | undefined>(undefined);
  void decodesAv1InHardware("webcodecs").then((yes) => av1.set(yes));
  const catalog = signals.computed((effect) => {
    const root = effect.get(published.out.catalog);
    if (!root?.video) return root;
    const renditions = playableSoFar(
      Object.entries(root.video.renditions),
      // The ladder's catalog lists the source by reference to its broadcast.
      ([, { codec, codedHeight, broadcast }]) => ({
        codec,
        height: codedHeight,
        source: broadcast !== undefined,
      }),
      () => effect.get(av1),
    );
    if (!renditions) return undefined;
    return { ...root, video: { ...root.video, renditions: Object.fromEntries(renditions) } };
  });
  const player = new Watch.Player({
    origin,
    name,
    catalogFormat: "manual",
    catalog,
    paused,
    delay,
    video: { canvas, visible, target, backend: "2d" },
    audio: { muted, volume },
    // Claims the connection's receive estimate, so the relay probes and the engine picks a
    // rendition that fits the link, as the engine's own element does.
    viewer: { viewers },
  });

  // No rung bigger than the picture is shown, as the engine's own element does.
  const resize = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (width <= 0 || height <= 0) return;
    const scale = window.devicePixelRatio || 1;
    automaticTarget = { width: Math.round(width * scale), height: Math.round(height * scale) };
    target.set(pinned ?? automaticTarget);
  });
  resize.observe(canvas);

  signals.run((effect) => {
    if (effect.get(player.video.source.out.error)?.name !== "NotSupportedError") return;
    emit("error", {
      code: "unsupported",
      message: "this browser can decode none of the video renditions",
      fatal: true,
    });
  });

  // Fetches a token, connects with it and, once the new connection sees the broadcast, makes
  // it the active one. The relay closes a session when its token expires, so this runs again
  // before then.
  let closed = false;
  let failures = 0;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;
  let grant: RelayGrant | undefined;
  /** The relay last dialed and when, to find the dials made to it. */
  let dialing: { url: string; since: number } | undefined;
  const renewLater = (ms: number) => {
    clearTimeout(renewTimer);
    renewTimer = setTimeout(() => void renew(), ms);
  };
  let renewing = false;
  // Counts the changes of relay, each of which overtakes the renewal under way.
  let changes = 0;
  // A lost relay is being replaced: there is no good connection to keep.
  let replacing = false;
  let fetchedAt = 0;
  // A new connection loads the broadcast again. For a moment it has no catalog and, while
  // playing, no frame, so the canvas goes black. The clock stays on the last frame meanwhile,
  // so a clip made then still gets a time.
  let handoverUntil = 0;
  let lastClock: number | undefined;
  let pausedClock: number | undefined;
  const currentClock = () => {
    const ms = frameWallClock(
      player.broadcast.out.catalog.peek(),
      player.renderer.out.timestamp.peek()?.asMillis(),
    );
    if (ms !== undefined) lastClock = ms;
    else if (performance.now() < handoverUntil) return lastClock;
    return ms;
  };
  const renew = async () => {
    clearTimeout(renewTimer);
    // One renewal at a time; the one running schedules the next.
    if (renewing) return;
    renewing = true;
    const change = changes;
    try {
      await switchRelay(change);
    } finally {
      if (change === changes) renewing = false;
    }
  };
  const switchRelay = async (change: number) => {
    let next: RelayGrant;
    try {
      next = await options.relay();
    } catch (error) {
      if (closed || change !== changes) return;
      failures++;
      const message = `no relay token: ${error instanceof Error ? error.message : String(error)}`;
      emit("error", { code: "connection", message, fatal: false });
      renewLater(retryDelay(failures));
      return;
    }
    if (closed || change !== changes) return;
    dialing = { url: next.url, since: Date.now() };
    const connection = new Watch.Net.Connection({ url: new URL(next.url), enabled: true });
    const previous = active.peek();
    if (previous) {
      const seen = sees(connection, options.broadcast, HANDOVER_TIMEOUT_MS);
      // A next relay that fails too is reported at once, by the watch on `error` below.
      await (replacing ? Promise.race([seen, connection.error.changed()]) : seen);
    }
    if (closed || change !== changes) {
      connection.close();
      return;
    }
    // The last frame stays up until the next relay's first.
    if (replacing) hold();
    replacing = false;
    play(next, connection);
  };
  /** Makes `connection` the active one. */
  const play = (next: RelayGrant, connection: Watch.Net.Connection) => {
    const previous = active.peek();
    grant = next;
    fetchedAt = Date.now();
    if (previous) handoverUntil = performance.now() + HANDOVER_TIMEOUT_MS;
    active.set(connection);
    previous?.close();
    const renewIn = renewDelay(next.ttlMs);
    if (renewIn !== undefined) renewLater(renewIn);
  };
  void renew();

  // Moves to a relay that may be faster. Unlike a renewal it gives up when that is not there.
  const moveTo = async (next: RelayGrant): Promise<boolean> => {
    clearTimeout(renewTimer);
    const change = ++changes;
    renewing = true;
    dialing = { url: next.url, since: Date.now() };
    const connection = new Watch.Net.Connection({ url: new URL(next.url), enabled: true });
    const there = await Promise.race([
      sees(connection, options.broadcast, ANSWER_MS),
      connection.error.changed().then(() => false),
    ]);
    if (closed || change !== changes) {
      connection.close();
      return false;
    }
    renewing = false;
    if (!there) {
      connection.close();
      const renewIn = renewDelay(grant?.ttlMs);
      if (renewIn !== undefined) renewLater(fetchedAt + renewIn - Date.now());
      return false;
    }
    hold();
    // The stutter has raised the delay. The next relay's first picture would stand still until the
    // engine had that much in hand, for no use there.
    if (calmDelay) setDelay(calmDelay);
    lastShown = player.renderer.out.timestamp.peek()?.asMicros();
    moved = true;
    play(next, connection);
    return true;
  };

  // The last frame, kept up while a lost relay is replaced: the engine paints its canvas black as
  // soon as the session ends or the connection changes.
  let still: HTMLCanvasElement | undefined;
  const hold = () => {
    still ??= freeze(canvas);
  };
  const letGo = () => {
    still?.remove();
    still = undefined;
  };

  // Whether a relay is lost or its link is slow. Only for a relay that was granted by name: there
  // is another to ask for then.
  let checking: RelayGrant | undefined;
  const checkRelay = async (cause: RelayLoss) => {
    const relay = grant;
    if (!relay?.relay || checking === relay) return;
    // A relay is right to close a session whose token ran out, as while a laptop slept.
    if (relay.ttlMs !== undefined && Date.now() - fetchedAt > relay.ttlMs) return;
    checking = relay;
    const answered = await answers(relay.url);
    if (closed || checking !== relay) return;
    checking = undefined;
    if (!answered && grant === relay && (!moving || still)) lose(cause);
  };
  const lose = (cause: RelayLoss) => {
    // The player counts the stall from here if it has not noticed one yet.
    if (moving) options.playback("stalled");
    moving = false;
    options.lost(cause);
  };

  // A relay that cannot be reached is retried forever; only a refusal stops it.
  let status = "disconnected";
  signals.run((effect) => {
    const connection = effect.get(active);
    if (!connection) return;
    // `@moq/net` races WebTransport with WebSocket. Read the winner from the
    // established connection, rather than inferring it from browser support.
    emit("transport", effect.get(connection.transport) ?? "unknown");
    const next = effect.get(connection.status);
    if (next === "connected") failures = 0;
    if (next === "disconnected" && status !== next) {
      emit("error", { code: "connection", message: "no session with the relay", fatal: false });
    }
    if (status === "connected" && next !== status && grant?.relay && showing()) {
      hold();
      void checkRelay("closed");
    }
    status = next;
  });
  signals.run((effect) => {
    const connection = effect.get(active);
    const error = connection && effect.get(connection.error);
    if (!error) return;
    // A refused token, such as one that expired before it could be renewed, is
    // recoverable while the page can fetch a new one.
    const renewable = grant?.ttlMs !== undefined;
    emit("error", { code: "connection", message: error.message, fatal: !renewable });
    if (renewable) {
      failures++;
      renewLater(retryDelay(failures));
    }
    // The first connection to this relay failed, so it is not there.
    if (grant?.relay) lose("unreachable");
  });

  // The engine picks a rendition and keeps the old one on screen until the new
  // one catches up. Over a link too slow for the old one it never does, because
  // the old one goes on taking the whole link: drop it, so the new one gets through.
  const overdue = overdueDownswitch(DOWNSWITCH_PATIENCE_MS);
  let reported = "";
  let restart: ReturnType<typeof setTimeout> | undefined;
  const rungTimer = setInterval(() => {
    const id = player.video.source.out.track.peek();
    const config = player.video.source.out.config.peek();
    if (id === undefined || !config) return;
    const selected = toRung(id, config);
    const available = Object.entries(player.video.source.out.available.peek()).map(([id, c]) =>
      toRung(id, c),
    );
    emit("rungs", available);
    const display = player.video.out.display.peek();
    const shown = display
      ? shownRung(
          selected,
          Object.entries(player.video.source.out.available.peek()).map(([id, c]) => toRung(id, c)),
          display,
        )
      : selected;
    // The catalog is republished for other changes too.
    if (JSON.stringify(shown) !== reported) {
      reported = JSON.stringify(shown);
      emit("rung", shown);
    }
    // A picture held on purpose, by pause or off screen, is not overdue.
    const playing = !paused.peek() && player.renderer.out.visible.peek();
    if (!overdue(shown, playing ? selected : shown, performance.now())) return;
    // Downloading stops while the video counts as out of sight; the picture stays.
    visible.set("never");
    restart = setTimeout(() => visible.set(visibility()));
  }, RUNG_INTERVAL_MS);

  // Tells the player when the picture starts moving and when it stalls. A picture held on
  // purpose, by pause or off screen, has not stalled.
  let lastShown: number | undefined;
  // When the picture last changed, or was last held on purpose.
  let movedAt = 0;
  let moving = false;
  // It plays from another relay since `moveTo`, which has not shown a picture yet.
  let moved = false;
  let stalledAt = -LATE_MS;
  /** The delay before the picture began to stutter. */
  let calmDelay: Watch.Clock.Duration | undefined;
  const showing = () => moving && !paused.peek() && player.renderer.out.visible.peek();
  /** Tells the player of a stall, once the picture has not changed for long enough. */
  const noticeStall = () => {
    const now = performance.now();
    if (!showing() || now - movedAt <= STALL_MS) return false;
    moving = false;
    if (now - stalledAt > LATE_MS) calmDelay = player.sync.out.delay.peek();
    stalledAt = now;
    // It is not enough here either.
    setDelay("auto");
    options.playback("stalled");
    return true;
  };
  signals.run((effect) => {
    effect.get(paused);
    effect.get(player.renderer.out.visible);
    movedAt = performance.now();
  });
  // At every frame, because the timer alone would miss stalls that end before it looks again. An
  // overloaded relay causes many of 500 to 700 ms.
  signals.run((effect) => {
    if (effect.get(player.renderer.out.timestamp) === undefined) return;
    noticeStall();
    movedAt = performance.now();
  });
  const playbackTimer = setInterval(() => {
    const shown = player.renderer.out.timestamp.peek()?.asMicros();
    if (shown !== undefined && shown !== lastShown) {
      lastShown = shown;
      letGo();
      if (!moving || moved) options.playback("playing");
      moving = true;
      moved = false;
    } else if (noticeStall()) {
      void checkRelay(status === "connected" ? "unreachable" : "closed");
    }
  }, RUNG_INTERVAL_MS);

  // The engine's clock gives the timestamp that should be on screen now, its delay behind the
  // newest arrivals. That plus the delay is the live edge; the frame on screen trails it by the
  // latency, and the engine aims for its delay.
  const latencyTimer = setInterval(() => {
    if (paused.peek() || !player.renderer.out.visible.peek()) return;
    const now = player.sync.now();
    const shown = player.renderer.out.timestamp.peek();
    if (now === undefined || shown === undefined) return;
    const delay = player.sync.out.delay.peek().asMillis();
    const ms = now.asMillis() + delay - shown.asMillis();
    emit("latency", { ms: Math.round(ms), targetMs: Math.round(delay) });
  }, LATENCY_INTERVAL_MS);

  return {
    tier: "live",
    setPaused: (value) => {
      if (value && !paused.peek()) pausedClock = currentClock();
      paused.set(value);
    },
    setAudio: (nextMuted, nextVolume) => {
      muted.set(nextMuted);
      volume.set(nextVolume);
    },
    setRung: (rung) => {
      pinned =
        rung?.width && rung.height
          ? {
              width: rung.width,
              height: rung.height,
            }
          : undefined;
      target.set(pinned ?? automaticTarget);
    },
    setPlaybackRate: () => {},
    keepDrawing: (keep) => {
      keepDrawing = keep;
      visible.set(visibility());
    },
    changeRelay: () => {
      changes++;
      renewing = false;
      replacing = true;
      void renew();
    },
    moveTo,
    transportCause: () => {
      if (!Watch.Net.Connection.isWebTransportSupported()) return "no-webtransport";
      if (permissionDenied()) return "permission";
      return dialing ? dialCause(dialing.url, dialing.since) : "timeout";
    },
    wallClock: () => {
      // A paused player drops its subscription, and a renewal's new one paints a fresh frame:
      // the clock stays where the viewer paused, not on the newer frame.
      if (paused.peek()) return pausedClock;
      return currentClock();
    },
    close: () => {
      closed = true;
      clearTimeout(renewTimer);
      clearInterval(rungTimer);
      clearInterval(latencyTimer);
      clearInterval(playbackTimer);
      clearTimeout(delayTimer);
      clearTimeout(restart);
      resize.disconnect();
      signals.close();
      player.close();
      active.peek()?.close();
      letGo();
      canvas.remove();
    },
  };
};

function toRung(
  id: string,
  config: { codedWidth?: number; codedHeight?: number; bitrate?: number },
) {
  return {
    id,
    width: config.codedWidth,
    height: config.codedHeight,
    bitrate: config.bitrate,
  } satisfies Rung;
}

/** Whether the relay at `url` takes a new connection in time. */
async function answers(url: string): Promise<boolean> {
  try {
    const session = await Watch.Net.Connection.connect({
      url: new URL(url),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    session.close();
    return true;
  } catch {
    return false;
  }
}

/** Whether `connection` sees `broadcast` announced within `timeoutMs`. Resolves as soon as it does. */
async function sees(
  connection: Watch.Net.Connection,
  broadcast: string,
  timeoutMs: number,
): Promise<boolean> {
  const announced = connection.announced(Watch.Net.Path.from(broadcast));
  const timeout = new Promise<undefined>((resolve) => setTimeout(resolve, timeoutMs));
  try {
    for (;;) {
      const update = await Promise.race([announced.next(), timeout]);
      if (!update) return false;
      if (update.kind === "present") return true;
    }
  } finally {
    announced.close();
  }
}
