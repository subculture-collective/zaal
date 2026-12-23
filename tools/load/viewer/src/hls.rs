//! A headless LL-HLS viewer: follows a stream's source rendition and its sound as a
//! low-latency player does, with blocking playlist reloads and part downloads, and
//! decodes nothing. The same behaviour as ../../hls-viewers.mjs, which `make load`
//! and the probe use, for a small share of its processor time and with no Node on
//! the machine.

use std::time::Duration;

use anyhow::Context;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use url::Url;

/// How far behind the live edge a viewer joins: MediaMTX's hold-back is about three parts.
const JOIN_PARTS: usize = 3;
/// A blocking reload answers within a part or so; this is a request gone wrong.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const RETRY: Duration = Duration::from_millis(500);
/// Failures in a row after which the viewer gives the server up, as hls.js's do.
const FAILURES: u32 = 3;

/// The part of a media playlist that matters here.
#[derive(Clone, Debug, PartialEq)]
struct Part {
    /// Its segment's sequence number, and its place in the segment.
    msn: u64,
    index: u64,
    uri: String,
    /// When its first frame was captured, by the playlist's dates, in Unix ms.
    capture: Option<f64>,
    duration: f64,
    /// Whether its segment is complete.
    complete: bool,
}

#[derive(Default)]
struct Media {
    init: Option<String>,
    parts: Vec<Part>,
}

/// An attribute's value in a tag's list, without its quotes.
fn attribute<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = line.split_once(':')?.1;
    loop {
        let (key, value) = rest.split_once('=')?;
        let (value, next) = match value.strip_prefix('"') {
            Some(quoted) => {
                let (value, after) = quoted.split_once('"')?;
                (value, after.strip_prefix(',').unwrap_or(after))
            }
            None => value.split_once(',').unwrap_or((value, "")),
        };
        if key.trim() == name {
            return Some(value);
        }
        rest = next;
    }
}

/// The first variant of a multivariant playlist (the source) and its audio.
fn parse_multivariant(playlist: &str, url: &Url) -> anyhow::Result<(Url, Option<Url>)> {
    let mut lines = playlist.lines().map(str::trim);
    let mut audio = None;
    while let Some(line) = lines.next() {
        if line.starts_with("#EXT-X-MEDIA:") && attribute(line, "TYPE") == Some("AUDIO") {
            audio = audio.or(attribute(line, "URI"));
        } else if line.starts_with("#EXT-X-STREAM-INF:") {
            let video = lines.next().context("a variant without a URI")?;
            // The audio may be listed after the variants.
            let audio = audio.or_else(|| {
                lines
                    .filter(|line| line.starts_with("#EXT-X-MEDIA:"))
                    .find(|line| attribute(line, "TYPE") == Some("AUDIO"))
                    .and_then(|line| attribute(line, "URI"))
            });
            let audio = audio.map(|uri| url.join(uri)).transpose()?;
            return Ok((url.join(video)?, audio));
        }
    }
    anyhow::bail!("no variant in the multivariant playlist")
}

fn parse_media(playlist: &str) -> anyhow::Result<Media> {
    let mut media = Media::default();
    let (mut msn, mut index) = (0, 0);
    // Where the next part starts, and where its segment did.
    let (mut at, mut segment_at) = (None::<f64>, None::<f64>);
    for line in playlist.lines().map(str::trim) {
        if let Some(value) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            msn = value.parse()?;
        } else if line.starts_with("#EXT-X-MAP:") {
            media.init = attribute(line, "URI").map(String::from);
        } else if let Some(value) = line.strip_prefix("#EXT-X-PROGRAM-DATE-TIME:") {
            let date = OffsetDateTime::parse(value, &Rfc3339)?;
            at = Some(date.unix_timestamp_nanos() as f64 / 1e6);
            segment_at = at;
        } else if line.starts_with("#EXT-X-PART:") {
            let duration = attribute(line, "DURATION").context("a part without a duration")?;
            let duration = duration.parse::<f64>()? * 1000.0;
            if let (Some(uri), None) = (attribute(line, "URI"), attribute(line, "GAP")) {
                media.parts.push(Part {
                    msn,
                    index,
                    uri: uri.to_string(),
                    capture: at,
                    duration,
                    complete: false,
                });
            }
            at = at.map(|at| at + duration);
            index += 1;
        } else if let Some(value) = line.strip_prefix("#EXTINF:") {
            let duration: f64 = value.split(',').next().unwrap_or(value).parse()?;
            segment_at = segment_at.map(|at| at + duration * 1000.0);
            at = segment_at;
        } else if !line.is_empty() && !line.starts_with('#') {
            // The segment's own URI ends it.
            for part in media.parts.iter_mut().rev().take_while(|p| p.msn == msn) {
                part.complete = true;
            }
            msn += 1;
            index = 0;
        }
    }
    Ok(media)
}

/// The parts to download after `last`, a part's segment and place in it, and the
/// blocking reload that waits for the one after them.
fn next_parts(parts: &[Part], last: Option<(u64, u64)>) -> (&[Part], Option<String>) {
    let from = match last {
        Some(last) => parts.partition_point(|p| (p.msn, p.index) <= last),
        None => parts.len().saturating_sub(JOIN_PARTS),
    };
    let fresh = &parts[from..];
    let newest = fresh.last().map(|p| (p.msn, p.index)).or(last);
    let reload = newest.map(|(msn, index)| {
        let complete = parts.iter().any(|p| p.msn == msn && p.complete);
        if complete {
            format!("_HLS_msn={}&_HLS_part=0", msn + 1)
        } else {
            format!("_HLS_msn={msn}&_HLS_part={}", index + 1)
        }
    });
    (fresh, reload)
}

/// Downloads `url`, and keeps the body only when asked to. Returns its size too.
async fn get(client: &reqwest::Client, url: &Url, keep: bool) -> anyhow::Result<(usize, Vec<u8>)> {
    let fetch = async {
        let mut response = client.get(url.clone()).send().await?;
        let status = response.status();
        // The path is left out: it can hold a token (#77).
        anyhow::ensure!(status.is_success(), "HTTP {}", status.as_u16());
        let (mut size, mut body) = (0, Vec::new());
        while let Some(chunk) = response.chunk().await? {
            size += chunk.len();
            if keep {
                body.extend_from_slice(&chunk);
            }
        }
        Ok((size, body))
    };
    match tokio::time::timeout(REQUEST_TIMEOUT, fetch).await {
        Ok(Ok(done)) => Ok(done),
        // reqwest's own message names the URL.
        Ok(Err(error)) => Err(match error.downcast::<reqwest::Error>() {
            Ok(error) => anyhow::Error::new(error.without_url()),
            Err(error) => error,
        }),
        Err(_) => anyhow::bail!("a request timed out"),
    }
}

async fn playlist(client: &reqwest::Client, url: &Url) -> anyhow::Result<String> {
    Ok(String::from_utf8(get(client, url, true).await?.1)?)
}

/// Follows one media playlist, calling `part` with the capture time, length and size
/// of each part as it arrives, and `failed` with each error. Ends only by giving up.
async fn follow(
    client: &reqwest::Client,
    url: &Url,
    mut part: impl FnMut(f64, f64, usize),
    failed: &impl Fn(&str),
) -> anyhow::Result<()> {
    let mut last = None;
    let mut query: Option<String> = None;
    let mut initialized = false;
    let mut failures = 0;
    loop {
        let step = async {
            let mut reload = url.clone();
            if let Some(query) = &query {
                reload.set_query(Some(query));
            }
            let media = parse_media(&playlist(client, &reload).await?)?;
            if let (false, Some(init)) = (initialized, &media.init) {
                get(client, &url.join(init)?, false).await?;
                initialized = true;
            }
            let (fresh, next) = next_parts(&media.parts, last);
            for piece in fresh {
                let (size, _) = get(client, &url.join(&piece.uri)?, false).await?;
                part(piece.capture.unwrap_or(f64::NAN), piece.duration, size);
                last = Some((piece.msn, piece.index));
            }
            if fresh.is_empty() {
                // The playlist is not waiting for the part asked for.
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            anyhow::Ok(next)
        };
        match step.await {
            Ok(next) => {
                failures = 0;
                query = next;
            }
            Err(error) => {
                failures += 1;
                if failures == FAILURES {
                    return Err(error);
                }
                failed(&format!("{error:#}"));
                query = None;
                tokio::time::sleep(RETRY).await;
            }
        }
    }
}

/// One viewer of the multivariant playlist at `url`. Returns only with the reason it
/// stopped receiving.
pub async fn watch(
    client: &reqwest::Client,
    url: &Url,
    video: impl FnMut(f64, f64, usize),
    sound: impl Fn(usize),
    failed: impl Fn(&str),
) -> anyhow::Error {
    let (source, audio) = match playlist(client, url)
        .await
        .and_then(|text| parse_multivariant(&text, url))
    {
        Ok(renditions) => renditions,
        Err(error) => return error,
    };
    let audio = async {
        match &audio {
            Some(url) => follow(client, url, |_, _, size| sound(size), &failed)
                .await
                .context("audio"),
            None => std::future::pending().await,
        }
    };
    let ended = tokio::select! {
        ended = follow(client, &source, video, &failed) => ended,
        ended = audio => ended,
    };
    ended.expect_err("a playlist is followed until it fails")
}

/// The HTTP client of one viewer: its own connections, as each real viewer has.
pub fn client(tls: Option<&rustls::ClientConfig>) -> anyhow::Result<reqwest::Client> {
    let builder = reqwest::Client::builder().no_proxy();
    Ok(match tls {
        Some(tls) => builder.tls_backend_preconfigured(tls.clone()),
        None => builder,
    }
    .build()?)
}

/// The TLS settings the viewers share, so that each does not read the root
/// certificates again. HTTP/2 where the server has it, as browsers do.
pub fn tls() -> anyhow::Result<rustls::ClientConfig> {
    use rustls_platform_verifier::ConfigVerifierExt;
    let mut config = rustls::ClientConfig::with_platform_verifier()?;
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The playlists and expectations of load.test.mjs.
    const MEDIA: &str = r#"#EXTM3U
#EXT-X-TARGETDURATION:1
#EXT-X-PART-INF:PART-TARGET=0.33333
#EXT-X-MEDIA-SEQUENCE:7
#EXT-X-MAP:URI="init.mp4"
#EXT-X-PROGRAM-DATE-TIME:2026-12-05T10:00:00.000Z
#EXT-X-PART:DURATION=0.50000,URI="a.mp4",INDEPENDENT=YES
#EXT-X-PART:DURATION=0.50000,URI="b.mp4"
#EXTINF:1.00000,
seg7.mp4
#EXT-X-PART:DURATION=0.50000,URI="c.mp4",INDEPENDENT=YES
#EXT-X-PRELOAD-HINT:TYPE=PART,URI="d.mp4"
"#;

    #[test]
    fn a_media_playlist_lists_parts_dated_across_segments() {
        let media = parse_media(MEDIA).unwrap();
        assert_eq!(media.init.as_deref(), Some("init.mp4"));
        let start = 1_796_464_800_000.0;
        let parts: Vec<_> = media
            .parts
            .iter()
            .map(|p| {
                let at = p.capture.unwrap() - start;
                (p.uri.as_str(), p.msn, p.index, at, p.complete)
            })
            .collect();
        assert_eq!(
            parts,
            [
                ("a.mp4", 7, 0, 0.0, true),
                ("b.mp4", 7, 1, 500.0, true),
                ("c.mp4", 8, 0, 1000.0, false),
            ]
        );
    }

    #[test]
    fn joins_near_the_live_edge_and_asks_for_the_part_after_the_newest() {
        let parts = parse_media(MEDIA).unwrap().parts;
        let (fresh, next) = next_parts(&parts, None);
        assert_eq!(fresh.len(), 3);
        assert_eq!(next.as_deref(), Some("_HLS_msn=8&_HLS_part=1"));
        assert!(next_parts(&parts, Some((8, 0))).0.is_empty());
        let (fresh, next) = next_parts(&parts[..2], Some((7, 0)));
        assert_eq!(fresh, &parts[1..2]);
        assert_eq!(next.as_deref(), Some("_HLS_msn=8&_HLS_part=0"));
    }

    #[test]
    fn a_multivariant_playlist_gives_the_source_and_the_sound() {
        let url = Url::parse("http://h/s.hang/index.m3u8").unwrap();
        let audio =
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"a,b\",URI=\"audio/index.m3u8\"\n";
        let variants = "#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\n720p/index.m3u8\n\
             #EXT-X-STREAM-INF:BANDWIDTH=1\n360p/index.m3u8\n";
        for text in [format!("{audio}{variants}"), format!("{variants}{audio}")] {
            let (video, sound) = parse_multivariant(&text, &url).unwrap();
            assert_eq!(video.as_str(), "http://h/s.hang/720p/index.m3u8");
            assert_eq!(sound.unwrap().as_str(), "http://h/s.hang/audio/index.m3u8");
        }
        assert!(parse_multivariant("#EXTM3U\n", &url).is_err());
    }
}
