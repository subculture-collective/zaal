/** A channel's break from its schedule, from `starts_at` up to `ends_at`. */
export interface Vacation {
  starts_at: string;
  ends_at: string;
}

/**
 * The break made by two `<input type="date">` values: from the start of the first day to the end
 * of the last, in the reader's time zone.
 */
export function breakRange(first: string, last: string): Vacation {
  const end = new Date(`${last}T00:00`);
  end.setDate(end.getDate() + 1);
  return { starts_at: new Date(`${first}T00:00`).toISOString(), ends_at: end.toISOString() };
}

/** What the channel page says about a break, naming its last day in the reader's time zone. */
export function breakNotice({ starts_at, ends_at }: Vacation, now = Date.now()): string {
  const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
  const starts = Date.parse(starts_at);
  const last = day(Date.parse(ends_at) - 1);
  return starts > now ? `On a break from ${day(starts)} until ${last}` : `On a break until ${last}`;
}
