// The dashboard's list of the streamer's recordings, to download, rename, hide and delete them.
// controld checks who asks; see control/README.md (Managing recordings). They can go to the
// streamer's YouTube channel too.

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../account-api.ts";
import { formatDuration, formatViews, pastBroadcasts, type Recording, vodPage } from "../past.ts";
import { fileName, filePath, fileSize } from "../recording-file.ts";
import { type Leaving, type Retention, removalNote, retentionPath } from "../retention.ts";
import { isSending, linkOutcome, uploadNote, type YouTube, youTubePath } from "../youtube.ts";
import { DeskHighlights } from "./DeskHighlights.tsx";
import { RecordingRetention } from "./RecordingRetention.tsx";
import { FormError, useAttempt } from "./useAttempt.tsx";
import { YouTubeLink } from "./YouTubeLink.tsx";
import "../styles/recordings.css";

const nameOf = (row: Recording | Leaving) => row.title || "Past broadcast";
const dateOf = (row: Recording | Leaving) =>
  row.started_at ? new Date(row.started_at).toLocaleString() : row.id;

// How often the state of the uploads is read while one is under way.
const uploadPollMs = 15_000;

export function Recordings({ broadcast }: { broadcast: string }) {
  // Undefined while loading, null when the server keeps none.
  const [rows, setRows] = useState<Recording[] | null>();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState("");
  const [deleting, setDeleting] = useState<Recording>();
  const [loadError, attemptLoad] = useAttempt();
  const [error, attempt] = useAttempt();
  // Undefined until read, and where the server does not say.
  const [retention, setRetention] = useState<Retention>();
  const [retentionError, attemptRetention] = useAttempt();

  const [youTube, setYouTube] = useState<YouTube>();
  const [youTubeError, attemptYouTube] = useAttempt();
  // Apart, so that reading the state again does not clear what a change said.
  const [youTubeLoadError, attemptYouTubeLoad] = useAttempt();
  // How linking went, when Google has just sent the streamer back here.
  const [outcome] = useState(() => new URLSearchParams(location.search).get("youtube"));
  const linked = outcome === null ? undefined : linkOutcome(outcome);
  const [status, setStatus] = useState(linked?.linked ? linked.text : "");
  const sending = youTube !== undefined && isSending(youTube);

  const loadYouTube = useCallback(
    () =>
      attemptYouTubeLoad(async () => {
        setYouTube(await api<YouTube>("GET", youTubePath));
      }),
    [attemptYouTubeLoad],
  );
  useEffect(() => {
    // A reload does not say it again.
    if (outcome !== null)
      history.replaceState(history.state, "", location.pathname + location.hash);
    void loadYouTube();
  }, [outcome, loadYouTube]);
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => void loadYouTube(), uploadPollMs);
    return () => clearInterval(timer);
  }, [sending, loadYouTube]);

  const loadRetention = useCallback(
    () =>
      attemptRetention(async () => {
        setRetention(await api<Retention>("GET", retentionPath));
      }),
    [attemptRetention],
  );
  const load = useCallback(
    () =>
      attemptLoad(async () => {
        setRows((await pastBroadcasts(broadcast, { hidden: true })) ?? null);
      }),
    [attemptLoad, broadcast],
  );
  useEffect(() => {
    void load();
    void loadRetention();
  }, [load, loadRetention]);

  async function saveRetention(choice: { days: number; warn: boolean }) {
    setBusy(true);
    setStatus("");
    await attemptRetention(async () => {
      setRetention(await api<Retention>("PUT", retentionPath, choice));
      setStatus("Saved.");
    });
    setBusy(false);
  }

  async function changeYouTube(method: string, body: unknown, done: string) {
    setBusy(true);
    setStatus("");
    await attemptYouTube(async () => {
      setYouTube(await api<YouTube>(method, youTubePath, body));
      setStatus(done);
    });
    setBusy(false);
  }

  async function linkYouTube() {
    setBusy(true);
    await attemptYouTube(async () => {
      const { url } = await api<{ url: string }>("POST", `${youTubePath}/link`);
      location.assign(url);
    });
    setBusy(false);
  }

  async function sendToYouTube(row: Recording | Leaving) {
    setBusy(true);
    setStatus("");
    await attempt(async () => {
      const path = `/api/vods/${encodeURIComponent(broadcast)}/${encodeURIComponent(row.id)}`;
      await api("POST", `${path}/youtube`);
      setStatus(`${nameOf(row)} will be sent to YouTube.`);
      await loadYouTube();
    });
    setBusy(false);
  }

  async function change(row: Recording, method: string, body: unknown, done: string) {
    setBusy(true);
    setStatus("");
    await attempt(async () => {
      const path = `/api/vods/${encodeURIComponent(broadcast)}/${encodeURIComponent(row.id)}`;
      await api(method, path, body);
      setStatus(done);
      setRenaming("");
      await Promise.all([load(), loadRetention()]);
    });
    setBusy(false);
  }

  // The link downloads by itself. This says how much is coming, or why nothing is.
  async function describeDownload(row: Recording | Leaving) {
    setStatus("");
    await attempt(async () => {
      const size = await fileSize(filePath(broadcast, row.id));
      setStatus(`Downloading ${nameOf(row)}, ${size}.`);
    });
  }

  const downloadLink = (row: Recording | Leaving) => (
    <a
      className="btn"
      href={filePath(broadcast, row.id)}
      download={fileName(row)}
      onClick={() => void describeDownload(row)}
    >
      Download
    </a>
  );

  const youTubeState = ({ id }: Recording | Leaving) => {
    const upload = youTube?.uploads[id];
    return (
      upload && (
        <p className="quiet">
          {uploadNote(upload)}{" "}
          {upload.url && <a href={upload.url}>{upload.state === "failed" ? "See it" : "Watch"}</a>}
        </p>
      )
    );
  };
  const youTubeButton = (row: Recording | Leaving) => {
    const upload = youTube?.uploads[row.id];
    if (!youTube?.channel || youTube.problem || (upload && upload.state !== "failed")) return null;
    return (
      <button type="button" className="btn" disabled={busy} onClick={() => sendToYouTube(row)}>
        {upload ? "Send to YouTube again" : "Send to YouTube"}
      </button>
    );
  };

  return (
    <section aria-labelledby="recordings-title" className="recordings">
      <h2 id="recordings-title">Recordings</h2>
      <p className="quiet">
        A hidden recording is off your channel; you and admins can still play it. Clips made from a
        recording keep working when you hide or delete it. Download one to keep it as a video file.
      </p>
      {retention && retention.soon.length > 0 && (
        <section aria-labelledby="recordings-soon-title" className="recordings-soon">
          <h3 id="recordings-soon-title">Deleted within a week</h3>
          <p>Download the ones you want to keep. A deleted recording cannot be brought back.</p>
          <ul aria-labelledby="recordings-soon-title">
            {retention.soon.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{nameOf(row)}</strong>
                  <p className="quiet">
                    {dateOf(row)} · {removalNote(row)}
                  </p>
                  {youTubeState(row)}
                </div>
                {downloadLink(row)}
                {youTubeButton(row)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {retention && (
        <RecordingRetention
          key={`${retention.days} ${retention.warn}`}
          retention={retention}
          busy={busy}
          onSave={saveRetention}
        />
      )}
      <FormError message={retentionError} />
      {youTube?.available && (
        <YouTubeLink
          key={`${youTube.channel?.id} ${youTube.auto} ${youTube.privacy}`}
          youTube={youTube}
          busy={busy}
          onLink={linkYouTube}
          onUnlink={() =>
            changeYouTube(
              "DELETE",
              undefined,
              "YouTube is unlinked. Videos that are there already stay.",
            )
          }
          onSave={(choice) => changeYouTube("PATCH", choice, "Saved.")}
        />
      )}
      {linked && !linked.linked && <FormError message={linked.text} />}
      <FormError message={youTubeError ?? youTubeLoadError} />
      {rows === undefined && !loadError && <p>Loading recordings…</p>}
      {rows === null && <p>Recordings unavailable.</p>}
      {rows?.length === 0 && <p>No finished broadcasts yet.</p>}
      {rows && rows.length > 0 && (
        <ul aria-label="Your recordings">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="recording-poster">
                {row.poster && <img src={row.poster} alt="" loading="lazy" />}
              </span>
              <div>
                <a href={vodPage(broadcast, row.id)}>{nameOf(row)}</a>
                {row.hidden && <strong className="recording-hidden">Hidden</strong>}
                <p className="quiet">
                  {dateOf(row)} · {formatDuration(row.duration_ms)} · {formatViews(row.views ?? 0)}
                </p>
                {retention?.recordings[row.id] && (
                  <p className="quiet">{removalNote(retention.recordings[row.id])}</p>
                )}
                {youTubeState(row)}
                {renaming === row.id ? (
                  <Rename
                    row={row}
                    busy={busy}
                    onCancel={() => setRenaming("")}
                    onSave={(title) => change(row, "PATCH", { title }, "Recording renamed.")}
                  />
                ) : (
                  <div className="clip-actions">
                    {downloadLink(row)}
                    {youTubeButton(row)}
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => setRenaming(row.id)}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        change(
                          row,
                          "PATCH",
                          { hidden: !row.hidden },
                          row.hidden ? "Recording shown." : "Recording hidden.",
                        )
                      }
                    >
                      {row.hidden ? "Show" : "Hide"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => setDeleting(row)}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p role="status">{status}</p>
      <FormError message={error ?? loadError} />
      <DeskHighlights broadcast={broadcast} after={rows} onRemove={loadRetention} />
      {deleting && (
        <ConfirmDelete
          row={deleting}
          onClose={() => setDeleting(undefined)}
          onConfirm={() => {
            setDeleting(undefined);
            void change(deleting, "DELETE", undefined, "Recording deleted.");
          }}
        />
      )}
    </section>
  );
}

function Rename({
  row,
  busy,
  onSave,
  onCancel,
}: {
  row: Recording;
  busy: boolean;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(row.title ?? "");
  function save(event: FormEvent) {
    event.preventDefault();
    onSave(title);
  }
  return (
    <form aria-label={`Rename ${nameOf(row)}`} onSubmit={save}>
      <label>
        Title
        <input
          required
          maxLength={140}
          // The button that opened the form is gone, so the focus moves here.
          ref={(input) => input?.focus()}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <div className="clip-actions">
        <button type="submit" className="btn fill" disabled={busy}>
          Save
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ConfirmDelete({
  row,
  onConfirm,
  onClose,
}: {
  row: Recording;
  onConfirm: () => void;
  onClose: () => void;
}) {
  // A modal dialog: Escape and Cancel close it, and the browser gives the focus back.
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="recording-dialog"
      aria-labelledby="recording-delete-heading"
      onClose={onClose}
    >
      <h2 id="recording-delete-heading">Delete this recording?</h2>
      <p>
        {nameOf(row)}, {dateOf(row)}. It leaves your channel and its link stops working. Its
        highlights are removed. Clips made from it keep working. This cannot be undone.
      </p>
      <div className="clip-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn fill" onClick={onConfirm}>
          Delete recording
        </button>
      </div>
    </dialog>
  );
}
