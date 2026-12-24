import { useState, useSyncExternalStore } from "react";
import { messageOf } from "../account-api.ts";
import { scene } from "../golive/scene.ts";
import { type Scene, scenes } from "../presentation-state.ts";

/** Switches the channel's scene, which the browser stream shows at once. */
export function SceneButtons({ channel, hint }: { channel: string; hint?: string }) {
  const { screen = "live" } = useSyncExternalStore(scene.subscribe, scene.get);
  const [error, setError] = useState("");

  async function choose(name: Scene) {
    setError("");
    try {
      await scene.choose(channel, name);
    } catch (failure) {
      setError(
        `Your stream from this browser shows “${scenes[name]}”. Other sources do not: ${messageOf(failure)}`,
      );
    }
  }

  return (
    <fieldset className="go-live-scenes">
      <legend>Scene</legend>
      <div className="actions">
        {(Object.keys(scenes) as Scene[]).map((name) => (
          <button
            key={name}
            className="btn"
            type="button"
            aria-pressed={name === screen}
            onClick={() => void choose(name)}
          >
            {scenes[name]}
          </button>
        ))}
      </div>
      {hint && <p className="hint">{hint}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
