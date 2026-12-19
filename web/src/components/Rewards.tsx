import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

type Reward = {
  id: string;
  title: string;
  cost: number;
  stock: number;
  cooldown: number;
  allow_text: boolean;
};
type Order = { id: string; title: string; viewer: string; cost: number; note: string };

function useRewards(channel: string) {
  const [items, setItems] = useState<Reward[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [revision, refresh] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh after a successful desk action.
  useEffect(() => {
    let current = true;
    setState("loading");
    api<Reward[]>("GET", `/api/channels/${encodeURIComponent(channel)}/rewards`).then(
      (data) => {
        if (current) {
          setItems(data);
          setState("ready");
        }
      },
      () => {
        if (current) {
          setItems([]);
          setState("failed");
        }
      },
    );
    return () => {
      current = false;
    };
  }, [channel, revision]);
  return { items, state, reload: () => refresh((n) => n + 1) };
}

export function Rewards({ channel }: { channel: string }) {
  const { items, state, reload } = useRewards(channel);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  if (state === "loading") return <p role="status">Loading rewards…</p>;
  if (state === "failed")
    return (
      <p role="alert">
        Could not load rewards.{" "}
        <button className="btn" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );
  if (!items.length) return <p role="status">This channel has no rewards yet.</p>;
  return (
    <section className="about" aria-label="Channel rewards">
      <h2>Channel rewards</h2>
      <ul className="about-panels">
        {items.map((item) => (
          <li key={item.id} className="about-panel">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const note = new FormData(form).get("note") ?? "";
                setBusy(true);
                try {
                  await api("POST", `/api/rewards/${item.id}/redeem`, {
                    request: crypto.randomUUID(),
                    note,
                  });
                  form.reset();
                  setNotice(`${item.title} queued for ${item.cost} points.`);
                } catch (err) {
                  setNotice(messageOf(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <h3>{item.title}</h3>
              {item.cooldown > 0 && <p>Cooldown of {item.cooldown} seconds</p>}
              {item.allow_text && (
                <label>
                  Message for the streamer (optional) <input name="note" maxLength={300} />
                </label>
              )}
              <button className="btn" disabled={busy} type="submit">
                Redeem for {item.cost} points
              </button>
            </form>
          </li>
        ))}
      </ul>
      <p role="status">{notice}</p>
    </section>
  );
}

export function RewardDesk({ channel }: { channel: string }) {
  const { items, reload } = useRewards(channel);
  const [queue, setQueue] = useState<Order[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh after a successful desk action.
  useEffect(() => {
    let current = true;
    const load = () =>
      api<Order[]>("GET", "/api/me/redemptions").then(
        (rows) => {
          if (current) setQueue(rows);
        },
        () => {
          if (current) setNotice("Could not refresh the reward queue.");
        },
      );
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [revision]);
  async function change(method: string, path: string, success: string, data?: unknown) {
    setBusy(true);
    try {
      await api(method, path, data);
      setNotice(success);
      reload();
      refresh((n) => n + 1);
      return true;
    } catch (err) {
      setNotice(messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Rewards</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          if (
            await change("POST", "/api/me/rewards", "Reward added.", {
              title: data.get("title"),
              cost: Number(data.get("cost")),
              cooldown: Number(data.get("cooldown")),
              stock: Number(data.get("stock")),
              allow_text: data.has("text"),
              alert: data.has("alert"),
            })
          )
            form.reset();
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Reward title
            <input name="title" required maxLength={80} />
          </label>
          <div className="field-row">
            <label>
              Point cost
              <input name="cost" type="number" required min={1} max={2147483647} />
            </label>
            <label>
              Cooldown in seconds
              <input name="cooldown" type="number" required min={0} defaultValue={0} />
            </label>
            <label>
              Stock (0 for unlimited)
              <input name="stock" type="number" required min={0} defaultValue={0} />
            </label>
          </div>
          <label>
            <input type="checkbox" name="text" /> Allow viewer text
          </label>
          <label>
            <input type="checkbox" name="alert" /> Show in alert overlay
          </label>
          <button className="btn fill" type="submit">
            Add reward
          </button>
        </fieldset>
      </form>
      <p role="status">{notice}</p>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {item.title} · {item.cost} points{" "}
            <button
              className="btn"
              disabled={busy}
              type="button"
              onClick={() => void change("DELETE", `/api/me/rewards/${item.id}`, "Reward retired.")}
            >
              Retire
            </button>
          </li>
        ))}
      </ul>
      <h3>Redemption queue</h3>
      {!queue.length && <p>No pending rewards.</p>}
      <ul>
        {queue.map((order) => (
          <li key={order.id}>
            {order.viewer} · {order.title} · {order.cost} points
            {order.note && <p>{order.note}</p>}
            <button
              className="btn"
              disabled={busy}
              type="button"
              onClick={() =>
                void change("POST", `/api/me/redemptions/${order.id}/fulfil`, "Reward fulfilled.")
              }
            >
              Fulfil
            </button>{" "}
            <button
              className="btn"
              disabled={busy}
              type="button"
              onClick={() =>
                void change("POST", `/api/me/redemptions/${order.id}/refund`, "Points refunded.")
              }
            >
              Refund
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
