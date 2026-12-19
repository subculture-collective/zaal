// The one place that writes and reads watch addresses. control/internal/watchurl is its Go twin,
// and deploy/tv/front.Caddyfile serves the app for the same paths.
//
// The broadcast of an ordinary channel, <channel>.hang, plays at /watch/<channel>, and its
// recordings at /watch/<channel>/recordings/<id>. Any other broadcast, such as the ladder
// live.hang/transcode.hang, keeps the query form, /?broadcast=…. Inside the app both forms are
// the same "watch query": ?broadcast=…&recording=… with the playback parameters after them.

const channelName = "[a-z0-9_]{3,25}";
const recordingID = String.raw`\d{8}T\d{6}(?:\.\d{1,9})?Z`;
const channelStream = new RegExp(`^(${channelName})\\.hang$`);
const recordingName = new RegExp(`^${recordingID}$`);
const watchPath = new RegExp(`^/watch/(${channelName})(?:/recordings/(${recordingID}))?/?$`);

/** The address that plays a watch query. It is always a path on this site. */
export function watchAddress(query: string | URLSearchParams | Record<string, string>): string {
  const rest = new URLSearchParams(query);
  const channel = channelStream.exec(rest.get("broadcast") ?? "")?.[1];
  if (!channel) return `/?${rest}`;
  rest.delete("broadcast");
  let path = `/watch/${channel}`;
  const recording = rest.get("recording");
  if (recording && recordingName.test(recording)) {
    rest.delete("recording");
    path += `/recordings/${recording}`;
  }
  return rest.size ? `${path}?${rest}` : path;
}

/** The watch query of an address in either form, or undefined if it is not a watch page. */
export function watchQuery(pathname: string, search: string): string | undefined {
  // vod.html is the old address of a recording, still found in saved links.
  if (pathname === "/" || pathname === "/vod.html") {
    return new URLSearchParams(search).has("broadcast") ? search : undefined;
  }
  const match = watchPath.exec(pathname);
  if (!match) return undefined;
  const [, channel, inPath] = match;
  const rest = new URLSearchParams(search);
  const recording = inPath ?? rest.get("recording");
  // The path names the stream; a query cannot point the same address somewhere else.
  rest.delete("broadcast");
  rest.delete("recording");
  const query = new URLSearchParams({ broadcast: `${channel}.hang` });
  if (recording) query.set("recording", recording);
  for (const [key, value] of rest) query.append(key, value);
  return `?${query}`;
}
