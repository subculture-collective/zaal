// How long a channel keeps its past broadcasts (#786). controld decides and deletes; see
// control/README.md (How long recordings are kept).

export const retentionPath = "/api/channel/recording-retention";

export interface Removal {
  at: string;
  /** Highlights keep the recording past the channel's limit. */
  highlighted?: boolean;
}

export interface Retention {
  /** 0 keeps recordings until they are deleted. */
  days: number;
  /** After this many days the platform removes a recording, whatever the channel chose. */
  platform_days: number;
  recordings: Record<string, Removal>;
}

export const retentionChoices = [
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 60, label: "60 days" },
  { days: 0, label: "Until I delete them" },
];

/** When a recording goes, in words. */
export function removalNote(
  removal: Removal,
  now = Date.now(),
  formatDate = (date: Date) => date.toLocaleDateString(),
): string {
  const at = new Date(removal.at);
  if (removal.highlighted)
    return `Its highlights keep it until ${formatDate(at)}, when the platform removes it.`;
  // The job runs once a day, so a recording past its time may still be listed.
  return at.getTime() <= now ? "Due to be removed." : `Removed after ${formatDate(at)}.`;
}
