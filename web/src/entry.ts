// Where this viewer came from to the stream they are watching, as one of a fixed list
// (control/directory). The heartbeat says it once, so the streamer sees counts by source. It
// keeps an outside site's host name only; the server cuts that to its domain.

export type Source =
  | "home"
  | "browse"
  | "following"
  | "reminder"
  | "raid"
  | "link"
  | "zaal"
  | "outside";

export interface Entry {
  source: Source;
  /** The outside site's host name. */
  referrer?: string;
}

/** The source a page of Zaal is. */
export function sourceOfPath(path: string): Source {
  if (path === "/") return "home";
  if (/^\/(browse|category|tag|search)$/.test(path)) return "browse";
  if (path === "/following") return "following";
  return "zaal";
}

/** The source of a page load, from document.referrer. With none, the viewer opened the address. */
export function sourceOfReferrer(referrer: string, origin: string): Entry {
  if (!URL.canParse(referrer)) return { source: "link" };
  const url = new URL(referrer);
  if (url.origin === origin) return { source: sourceOfPath(url.pathname) };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { source: "link" };
  return { source: "outside", referrer: url.hostname };
}

let current: string | undefined;
let previous: string | undefined;

/** Told of every page the app shows. Telling it the same page again changes nothing. */
export function noteLocation(path: string) {
  if (path === current) return;
  previous = current;
  current = path;
}

const markKey = "zaal-entry";
const countedKey = "zaal-entry-counted";

// Session storage lasts as long as the tab, which is how long the viewer's id does.
function read(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // No storage: the source may be guessed, or said again after a reload.
  }
}

/** Set before following something the address cannot tell apart, such as a raid. */
export function markEntry(source: "reminder" | "raid", broadcast: string) {
  write(markKey, `${source} ${broadcast}`);
}

/** Where the viewer came from to broadcast. */
export function entryTo(broadcast: string): Entry {
  const [source, marked] = read(markKey).split(" ");
  if (marked === broadcast && (source === "reminder" || source === "raid")) return { source };
  if (previous !== undefined) return { source: sourceOfPath(previous) };
  return sourceOfReferrer(globalThis.document?.referrer ?? "", globalThis.location?.origin ?? "");
}

/** Whether the server has counted this tab's arrival at broadcast. */
export function isCounted(broadcast: string): boolean {
  return read(countedKey).split(" ").includes(broadcast);
}

export function setCounted(broadcast: string) {
  if (!isCounted(broadcast)) write(countedKey, `${read(countedKey)} ${broadcast}`.trim());
  if (read(markKey).split(" ")[1] === broadcast) write(markKey, "");
}
