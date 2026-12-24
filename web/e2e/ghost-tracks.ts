// A stream whose catalog lists a video track that does not exist. A streamer's browser writes its
// own catalog, so a changed page can say anything there.
//
// Usage: node ghost-tracks.ts <relay URL with a token> <broadcast>
import * as Moq from "@moq/net";

const [url, broadcast] = process.argv.slice(2);
const origin = new Moq.Origin.Producer();
const route = origin.route(Moq.Path.from(broadcast));
const catalog = route.broadcast.createTrack("catalog.json");
const ghost = {
  codec: "avc1.42c01f",
  container: { kind: "legacy" },
  codedWidth: 1280,
  codedHeight: 720,
};
catalog?.writeFrame({
  payload: new TextEncoder().encode(JSON.stringify({ video: { renditions: { ghost } } })),
  timestamp: Moq.Time.Timestamp.unscaled(0),
});
const session = await Moq.Connection.connect({ url: new URL(url), publish: origin.consume() });
route.announce();
console.log("live");
await session.closed;
