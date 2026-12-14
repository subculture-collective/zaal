// What goes with the Clip control in the row under the video: how long a clip of a recording
// is, and the link to the clip once it is made.
import type { ClipState } from "./useClip.ts";

export function ClipStatus({
  clip: { signedIn, result, length, setLength },
  recording,
}: {
  clip: ClipState;
  recording: boolean;
}) {
  return (
    <>
      {signedIn && recording && (
        <label>
          Clip length (s)
          <input
            id="clip-length"
            type="number"
            min="1"
            max="60"
            value={length}
            onChange={(event) => setLength(Number(event.currentTarget.value))}
          />
        </label>
      )}
      <output id="clip-result" className="clip-result">
        {result.state === "clipping" && "clipping…"}
        {result.state === "failed" && `cannot clip: ${result.reason}`}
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
