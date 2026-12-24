// How long a channel keeps its past broadcasts (#786). controld decides and deletes; see
// control/README.md (How long recordings are kept).

export const retentionPath = "/api/channel/recording-retention";

export interface Removal {
  at: string;
  /** Highlights keep the recording past the channel's limit. */
  highlighted?: boolean;
}

/** A recording that goes within a week. */
export interface Leaving {
  id: string;
  title?: string;
  started_at: string | null;
  at: string;
}

export interface Retention {
  days: number;
  /** After this many days the platform removes a recording, whatever the channel chose. */
  platform_days: number;
  /** Whether an email comes before recordings go. */
  warn: boolean;
  recordings: Record<string, Removal>;
  /** The first to go first. */
  soon: Leaving[];
}

export const retentionChoices = [7, 14, 30];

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
