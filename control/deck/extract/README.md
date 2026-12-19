# Reading a deck or clip room link

Create one extractor with `extract.New(db, cfg.PublicURL, youtubeKey)`. It
returns `(*extract.Extractor, error)`. Pass controld's PostgreSQL pool and
public origin. An empty key disables the YouTube Data API and caption requests.

1. Call `kind, err := e.Detect(rawURL)` during intake. It checks URL syntax
   and classifies the link without I/O. It cannot tell whether a link is public
   or playable.
2. Queue the link before calling `m, err := e.Extract(ctx, rawURL)` from a
   bounded worker. Keep the link if the lookup fails. The package makes no
   database writes or model calls, including for pending items.
3. Save the fields the caller needs from `extract.Metadata`. Missing strings
   are empty. Missing `PublishedAt` and `DurationSeconds` are nil. `Text` holds
   the article body, post text or captions. Treat all returned text as
   untrusted plain text. `Thumbnail` is a reference, never a downloaded image.
   Use the guarded preview path before displaying remote images.

| Kind | Source and limits |
| --- | --- |
| `article` | Open Graph and fallback tags, then Go-Readability on the same page. A page can have a title without readable text. |
| `youtube`, `youtube_short` | oEmbed. With a key, also try Data API metadata and the first public caption track advertised on the watch page. Keep up to 8,000 Unicode characters. No private tracks or transcription. |
| `youtube_playlist` | One oEmbed card or page preview. No playlist expansion. |
| `twitter` (X), `tiktok`, `reddit` | oEmbed title and post text when present. Embedded scripts and frames are discarded. |
| `instagram`, `twitch_clip`, `twitch_vod` | Page metadata only. No sign-in or media download. |
| `zaal_clip` | The configured origin's `/clips/<id>`, or an older `/clip.html?id=…` link. Read the clip and creator from PostgreSQL. Hidden, deleted and gone clips yield no metadata. |
| `zaal_recording` | The same origin's `/` or `/vod.html` with `broadcast` and `recording`. Read the matching `recording_stats` row. Unlisted recordings may lack a row. A row does not prove the recording still plays. |

For the clip room, call `e.Video(ctx, rawURL)` after intake has canonicalized
the link. It uses the same local lookups and reads only display metadata
from YouTube oEmbed and the YouTube or Twitch clip page. It skips captions
and the Data API. Length is optional when the page omits it. The clip room
reads recording length separately from the recording index.

All remote requests use `preview.PublicClient()`. Reads share an eight-second
deadline and stop after the first MiB of each response. If oEmbed supplies
neither a title nor text, the extractor tries page metadata. Provider changes,
consent pages, missing tracks and partial responses can leave fields empty.
Local lookups never fall back to HTTP. Playback still needs its own visibility
and availability checks.

Run `go test ./deck/extract` from `control`. Tests use synthetic responses
and a temporary PostgreSQL database with the auth and VOD migrations.
