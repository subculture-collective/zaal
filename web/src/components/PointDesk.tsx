import { useEffect, useState } from "react";
import { api, fields, messageOf } from "../account-api.ts";

export function PointDesk({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/points/manage`;
  const [access, setAccess] = useState<{ owner: boolean }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    api<{ owner: boolean }>("GET", path).then(
      (data) => {
        if (active) setAccess(data);
      },
      () => {
        if (active) setAccess(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [path]);

  async function change(body: object, success: string) {
    setBusy(true);
    setNotice("");
    try {
      await api("POST", path, body);
      setNotice(success);
    } catch (err) {
      setNotice(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (!access) return null;
  return (
    <section>
      <h2>Viewer balances</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const { viewer, amount } = fields(event.currentTarget);
          const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
          if (!action) return;
          void change(
            { action, viewer: viewer.trim(), amount: Number(amount) },
            action === "grant"
              ? `Granted ${amount} points to ${viewer}.`
              : `Removed ${amount} points from ${viewer}.`,
          );
        }}
      >
        <fieldset disabled={busy}>
          <div className="field-row">
            <label>
              Viewer name
              <input name="viewer" required maxLength={25} />
            </label>
            <label>
              Amount
              <input name="amount" type="number" min={1} max={2147483647} required />
            </label>
          </div>
          <button type="submit" className="btn fill" value="grant">
            Grant points
          </button>{" "}
          <button type="submit" className="btn" value="remove">
            Remove points
          </button>
        </fieldset>
      </form>
      <p role="status">{notice}</p>
      {access.owner && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(
                `Reset every viewer’s points in ${channel} to zero? This cannot be undone.`,
              )
            ) {
              void change({ action: "reset", confirm: channel }, `Reset all points in ${channel}.`);
            }
          }}
        >
          Reset all points
        </button>
      )}
    </section>
  );
}
