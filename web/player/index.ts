// The switch-tv player component. See README.md.
import { hlsEngine } from "./hls.ts";
import { moqEngine } from "./moq.ts";
import { Player, type PlayerOptions } from "./player.ts";
import { stageEngine } from "./stage.ts";

export type { TransportCause } from "./dial.ts";
export type {
  Delivery,
  Duration,
  FrontRow,
  FrontRowOffer,
  Latency,
  Player,
  PlayerError,
  PlayerEvents,
  PlayerOptions,
  RelayAsk,
  RelayGrant,
  RelayLoss,
  RelaySwitch,
  Rung,
  StageSeat,
  Tier,
  TierChange,
  TierReason,
  Transport,
} from "./player.ts";
export { type QoEBatch, type QoEEvent, type QoEOptions, reportQoE } from "./qoe.ts";

/** Adds a player to `container` and starts playing `options.broadcast`. */
export function createPlayer(container: HTMLElement, options: PlayerOptions): Player {
  return new Player(
    {
      live: moqEngine,
      fallback: hlsEngine,
      stage: stageEngine,
      liveLacks: () => {
        if (typeof WebTransport !== "function") return "no-webtransport";
        if (typeof VideoDecoder !== "function") return "no-decoder";
        return undefined;
      },
    },
    container,
    options,
  );
}
