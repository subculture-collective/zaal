// A streamer's stream key and where to send it. The key itself is only in the reply that makes
// it: it is shown until the streamer hides it, and then it is gone from the page. The server
// addresses of the streamer's ingest slot come with it, and hold no key.

import { useEffect, useId, useRef, useState } from "react";
import { api, type StreamKey, type User } from "../account-api.ts";
import { srtWithKey } from "../copy.ts";
import { CopyField } from "./CopyField.tsx";
import { FormError, useAttempt } from "./useAttempt.tsx";

type KeyInfo = Omit<StreamKey, "key">;

export function StreamKeySection({ onUser }: { onUser: (user: User) => void }) {
  const [info, setInfo] = useState<KeyInfo>();
  const [newKey, setNewKey] = useState<string>();
  const [replacing, setReplacing] = useState(false);
  const [error, attempt] = useAttempt();

  useEffect(() => {
    void attempt(async () => setInfo(await api<StreamKey>("GET", "/api/stream-key")));
  }, [attempt]);

  const make = () =>
    attempt(async () => {
      const { key, ...made } = await api<StreamKey>("POST", "/api/stream-key");
      setInfo(made);
      setNewKey(key);
      onUser(await api<User>("GET", "/api/me"));
    });

  return (
    <section className="panel" aria-labelledby="stream-key-title">
      <h2 id="stream-key-title">Stream key</h2>
      {info && (
        <p>
          {info.created_at
            ? `Your key for ${info.broadcast} was made ${new Date(info.created_at).toLocaleString()}.`
            : `You have no stream key for ${info.broadcast} yet.`}
        </p>
      )}
      {newKey && (
        <>
          <CopyField secret label="New key, shown only now" value={newKey} />
          <div className="actions">
            <button className="btn" type="button" onClick={() => setNewKey(undefined)}>
              Hide the key
            </button>
          </div>
        </>
      )}
      <p>
        Send the key as the SRT stream id, the RTMP stream key or the WHIP bearer token. Replacing
        it stops the old key at once.
      </p>
      <div className="actions">
        {info?.created_at ? (
          <button className="btn fill" type="button" onClick={() => setReplacing(true)}>
            Replace the stream key
          </button>
        ) : (
          <button className="btn fill" type="button" onClick={make}>
            Make a stream key
          </button>
        )}
      </div>
      <FormError message={error} />
      {info && <Ingest ingest={info.ingest} newKey={newKey} />}
      {replacing && (
        <ConfirmReplace
          done={(confirmed) => {
            setReplacing(false);
            if (confirmed) void make();
          }}
        />
      )}
    </section>
  );
}

/** The server addresses of the streamer's slot, or why there are none. */
function Ingest({ ingest, newKey }: { ingest: KeyInfo["ingest"]; newKey: string | undefined }) {
  if (!ingest) {
    return (
      <div className="ingest">
        <h3>Streaming software</h3>
        <p>Ingest is not set up for your channel yet, so there are no server addresses to show.</p>
      </div>
    );
  }
  return (
    <div className="ingest">
      <h3>Streaming software</h3>
      <p>
        These addresses work only from the local network (the LAN) today. Set the keyframe interval
        to 1 second and turn B-frames off.
      </p>
      <CopyField label="SRT server" value={ingest.srt} />
      {newKey && (
        <CopyField
          secret
          label="SRT address with your new key"
          value={srtWithKey(ingest.srt, newKey)}
        />
      )}
      <p className="hint">
        SRT: the address needs your key as <code>?streamid=</code> after it. Where the software
        takes one address, such as OBS's Server field, use the address with your key
        {newKey ? " above" : ", which is shown only with a new key"}.
      </p>
      {ingest.rtmp && (
        <>
          <CopyField label="RTMP server" value={ingest.rtmp} />
          <p className="hint">RTMP: put your key in the stream key field. RTMP is not encrypted.</p>
        </>
      )}
    </div>
  );
}

/** Asks before the key is replaced. Cancel, Escape and a click outside keep the old key. */
function ConfirmReplace({ done }: { done: (confirmed: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // Replace closes the dialog as Escape does, so the browser gives the focus back; only then
  // does the dialog go.
  const confirmed = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby={heading}
      onClose={() => done(confirmed.current)}
    >
      <h3 id={heading}>Replace your stream key?</h3>
      <p>
        The old key stops working at once. Streaming software that uses it must be given the new key
        before it can go live again. A stream that is live now keeps going until it ends.
      </p>
      <div className="actions">
        <button className="btn" type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button
          className="btn fill"
          type="button"
          onClick={() => {
            confirmed.current = true;
            dialog.current?.close();
          }}
        >
          Replace the key
        </button>
      </div>
    </dialog>
  );
}
