// Copy buttons. navigator.clipboard.writeText raises no copy event, so the analytics that watch
// copy events (see components/secret.ts) never see a secret copied this way.

/** What a Copy button can write to; the browser's clipboard has this shape. */
export interface TextClipboard {
  writeText(text: string): Promise<void>;
}

/** Writes the text to the clipboard. False when there is no clipboard or it refused. */
export async function copyText(
  clipboard: TextClipboard | undefined,
  text: string,
): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The SRT address with the stream key as its stream id, for software that takes one address. */
export function srtWithKey(srt: string, key: string): string {
  return `${srt}?streamid=${encodeURIComponent(key)}`;
}
