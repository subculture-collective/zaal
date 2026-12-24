// Sending recordings to the streamer's own YouTube channel (#897). controld uploads them; see
// control/README.md (Recordings on YouTube).

export const youTubePath = "/api/channel/youtube";

export type Privacy = "private" | "unlisted" | "public";

export const privacyChoices: readonly { value: Privacy; label: string }[] = [
  { value: "private", label: "Only you" },
  { value: "unlisted", label: "Anyone with the link" },
  { value: "public", label: "Everyone" },
];

export interface Upload {
  state: "waiting" | "uploading" | "processing" | "done" | "failed";
  percent: number;
  /** The video's page, once YouTube has all of it. */
  url?: string;
  /** Why it waits or failed, or what to know about one that is there. */
  note?: string;
}

export interface YouTube {
  /** False where the server's operator has not set this up. */
  available: boolean;
  channel: { id: string; title: string } | null;
  /** Whether each recording goes there by itself. */
  auto: boolean;
  privacy: Privacy;
  /** Why the link no longer works. */
  problem?: string;
  /** By recording. */
  uploads: Record<string, Upload>;
}

/** Whether an upload is under way, so that its progress is worth asking for again. */
export function isSending({ uploads }: YouTube): boolean {
  return Object.values(uploads).some(({ state }) => !["done", "failed"].includes(state));
}

/** Where an upload is, in words. */
export function uploadNote({ state, percent, note }: Upload): string {
  switch (state) {
    case "waiting":
      return note || "Waiting to be sent to YouTube.";
    case "uploading":
      return `Sending to YouTube, ${percent}%.`;
    case "processing":
      return "On YouTube, which is still processing it.";
    case "done":
      return note || "On YouTube.";
    case "failed":
      return `Not on YouTube. ${note ?? ""}`.trim();
  }
}

/** What to say after Google sent the streamer back, by the outcome in the address. */
export function linkOutcome(outcome: string): { linked: boolean; text: string } {
  const failed = (text: string) => ({ linked: false, text });
  switch (outcome) {
    case "linked":
      return { linked: true, text: "Your YouTube channel is linked." };
    case "refused":
      return failed("YouTube was not linked, because you did not allow it.");
    case "scopes":
      return failed(
        "YouTube was not linked. Try again, and allow both: to upload videos, and to see your channel.",
      );
    case "no-channel":
      return failed(
        "That Google account has no YouTube channel. Make one on YouTube, or choose another account.",
      );
    case "expired":
      return failed("Linking took too long, or you were signed out. Try again.");
    default:
      return failed("YouTube could not be linked now. Try again later.");
  }
}
