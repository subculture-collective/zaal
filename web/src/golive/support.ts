// Whether this browser can make a stream every viewer can watch. The LL-HLS viewers, the
// transcoder and the recordings all need H.264, so a browser that has another encoder only is told
// to use streaming software instead of going live for some of the viewers.

const VIDEO: VideoEncoderConfig = {
  codec: "avc1.42E01E",
  width: 640,
  height: 360,
  framerate: 30,
  bitrate: 600_000,
  avc: { format: "annexb" },
};

/** Why this browser cannot go live, or "" when it can. */
export async function unsupported(): Promise<string> {
  if (!navigator.mediaDevices?.getUserMedia)
    return "This browser gives this page no camera. Open it over https in an up-to-date browser.";
  if (!("VideoEncoder" in globalThis) || !("AudioEncoder" in globalThis))
    return "This browser cannot encode a stream. Use an up-to-date Chrome, Edge or Safari.";
  try {
    if ((await VideoEncoder.isConfigSupported(VIDEO)).supported) return "";
  } catch {
    // A browser that does not know the codec may throw.
  }
  return "This browser cannot encode H.264 video, which viewers on phones and recordings need. Use an up-to-date Chrome, Edge or Safari.";
}

/**
 * Whether the picture goes on while this page is hidden. Firefox cannot read a camera there, so
 * @moq/publish takes the pictures of a <video>, which stands still while nobody sees the page.
 */
export async function goesOnHidden(): Promise<boolean> {
  if ("MediaStreamTrackProcessor" in globalThis) return true;
  // Safari has it in workers only.
  const code = new Blob(["postMessage('MediaStreamTrackProcessor' in self)"], {
    type: "text/javascript",
  });
  const url = URL.createObjectURL(code);
  let worker: Worker | undefined;
  try {
    return await new Promise((resolve, reject) => {
      worker = new Worker(url);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = reject;
    });
  } catch {
    return false;
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}

/**
 * AAC, or Opus where the browser cannot encode AAC. AAC is what streaming software sends, and the
 * older of the two for LL-HLS players.
 */
export async function audioCodec(): Promise<"aac" | "opus"> {
  try {
    const { supported } = await AudioEncoder.isConfigSupported({
      codec: "mp4a.40.2",
      sampleRate: 48_000,
      numberOfChannels: 2,
      bitrate: 128_000,
    });
    if (supported) return "aac";
  } catch {
    // As above.
  }
  return "opus";
}
