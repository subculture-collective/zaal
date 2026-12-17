import { useEffect, useRef, useState } from "react";
import { MAX_TITLE } from "../../clips.ts";
import type { ClipState } from "./useClip.ts";

export function ClipStatus({ clip }: { clip: ClipState }) {
  const { result, draft } = clip;
  return (
    <>
      {draft && <ClipEditor clip={clip} draft={draft} />}
      <output id="clip-result" className="clip-result">
        {!draft && result.state === "clipping" && "Opening editor…"}
        {!draft && result.state === "failed" && result.reason}
        {result.state === "done" && (
          <>
            Clip:{" "}
            <a id="clip-link" href={result.clip.page}>
              {new URL(result.clip.page, location.href).href}
            </a>
          </>
        )}
      </output>
    </>
  );
}

function ClipEditor({ clip, draft }: { clip: ClipState; draft: NonNullable<ClipState["draft"]> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(draft.source.live ? Math.max(0, draft.seconds - 30) : 0);
  const [end, setEnd] = useState(draft.source.live ? draft.seconds : Math.min(30, draft.seconds));
  const [failed, setFailed] = useState(false);
  const busy = clip.result.state === "clipping";
  const from = draft.offset / 1000 + start;
  const until = draft.offset / 1000 + end;
  useEffect(() => {
    const panel = dialog.current;
    const media = video.current;
    if (!panel || !media) return;
    panel.showModal();
    let disposed = false;
    let destroy = () => {};
    void import("hls.js")
      .then(({ default: Hls }) => {
        if (disposed) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ startPosition: draft.offset / 1000 });
          destroy = () => hls.destroy();
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (data.fatal) setFailed(true);
          });
          hls.loadSource(draft.source.playlist);
          hls.attachMedia(media);
        } else media.src = draft.source.playlist;
      })
      .catch(() => setFailed(true));
    return () => {
      disposed = true;
      destroy();
      panel.close();
    };
  }, [draft]);
  useEffect(() => {
    const media = video.current;
    if (!media) return;
    function replay() {
      if (media) {
        media.currentTime = from;
        void media.play().catch(() => {});
      }
    }
    if (media.readyState) replay();
    media.addEventListener("loadedmetadata", replay);
    return () => media.removeEventListener("loadedmetadata", replay);
  }, [from]);
  function cancel() {
    if (!busy && window.confirm("Discard this clip?")) clip.cancel();
  }
  return (
    <dialog
      ref={dialog}
      className="clip-editor"
      aria-labelledby="clip-heading"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id="clip-heading">Create clip</h2>
      <video
        ref={video}
        muted
        playsInline
        controls
        aria-label="Clip preview"
        onError={() => setFailed(true)}
        onTimeUpdate={({ currentTarget: v }) => {
          if (!v.seeking && (v.currentTime >= until || v.currentTime < from - 0.05))
            v.currentTime = from;
        }}
        onEnded={({ currentTarget: v }) => {
          v.currentTime = from;
          void v.play().catch(() => {});
        }}
      />
      {failed && <p role="alert">Preview unavailable.</p>}
      <fieldset disabled={busy}>
        <legend>Trim · {end - start} s</legend>
        <label>
          Start · {start} s
          <input
            type="range"
            aria-label="Start"
            min={0}
            max={draft.seconds}
            step={1}
            value={start}
            onChange={(e) => setStart(Math.min(end - 1, e.target.valueAsNumber))}
          />
        </label>
        <label>
          End · {end} s
          <input
            type="range"
            aria-label="End"
            min={0}
            max={draft.seconds}
            step={1}
            value={end}
            onChange={(e) => setEnd(Math.max(start + 1, e.target.valueAsNumber))}
          />
        </label>
        <label>
          Clip title
          <input
            required
            maxLength={MAX_TITLE}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {clip.result.state === "failed" && <p role="alert">{clip.result.reason}</p>}
        <footer>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!title.trim() || !clip.signedIn}
            onClick={() => clip.save(start, end, title)}
          >
            Save
          </button>
        </footer>
      </fieldset>
    </dialog>
  );
}
