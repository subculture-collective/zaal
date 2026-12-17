//! What the recorder reads from a stream's hang catalogs.

use serde_json::Value;
pub(crate) use switch_tv_media::catalog::{clock, plausible};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Video,
    Audio,
}

/// One track to record.
#[derive(Clone, Debug, PartialEq)]
pub struct Rendition {
    /// Its folder in the recording: `source`, `audio`, or the rung's name.
    pub name: String,
    pub broadcast: String,
    pub track: String,
    pub kind: Kind,
}

/// Every track of a stream worth keeping: the source's video and audio, then the
/// rungs the transcoder lists in `<stream>/transcode.hang`. Entries the ladder
/// refers back to the source with (a `broadcast` of their own) are the source's.
pub fn renditions(stream: &str, source: &Value, ladder: Option<&Value>) -> Vec<Rendition> {
    let mut found = Vec::new();
    for (kind, section, first) in [
        (Kind::Video, "video", "source"),
        (Kind::Audio, "audio", "audio"),
    ] {
        for (i, track) in tracks(source, section, |_| true).into_iter().enumerate() {
            let name = match i {
                0 => first.to_owned(),
                _ => format!("{first}-{}", folder(&track)),
            };
            found.push(Rendition {
                name,
                broadcast: stream.to_owned(),
                track,
                kind,
            });
        }
    }
    if let Some(ladder) = ladder {
        let broadcast = format!("{stream}/transcode.hang");
        for track in tracks(ladder, "video", |config| config["broadcast"].is_null()) {
            found.push(Rendition {
                name: folder(track.rsplit('/').next().unwrap_or(&track)),
                broadcast: broadcast.clone(),
                track,
                kind: Kind::Video,
            });
        }
    }
    found
}

fn tracks(catalog: &Value, section: &str, wanted: fn(&Value) -> bool) -> Vec<String> {
    catalog[section]["renditions"]
        .as_object()
        .map(|tracks| {
            tracks
                .iter()
                .filter(|(_, config)| wanted(config))
                .map(|(track, _)| track.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn folder(name: &str) -> String {
    name.chars()
        .map(|c| match c.is_ascii_alphanumeric() || "_-.".contains(c) {
            true => c,
            false => '-',
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, SystemTime};

    use super::*;
    use serde_json::json;

    fn at(text: &str) -> SystemTime {
        humantime::parse_rfc3339(text).unwrap()
    }

    #[test]
    fn segment_offset_can_bring_an_old_clock_into_range() {
        let now = at("2026-12-05T02:00:00Z");
        let zero = clock(&json!({"clock": {"wall": 218592000000000u64}})).unwrap();
        assert!(!plausible(zero, now));
        assert!(plausible(zero + Duration::from_secs(7200), now));
    }

    #[test]
    fn records_the_source_its_sound_and_every_rung() {
        // As the pinned moq CLI and transcode.sh write them.
        let source = json!({
            "video": {"renditions": {"0.avc3": {"codedHeight": 720}}},
            "audio": {"renditions": {"1.aac": {}}},
        });
        let ladder = json!({
            "video": {"renditions": {
                "0.avc3": {"broadcast": "."},
                "video/360p": {},
                "video/480p": {},
            }},
            "audio": {"renditions": {"1.aac": {"broadcast": "."}}},
        });
        let found: Vec<_> = renditions("a.hang", &source, Some(&ladder))
            .into_iter()
            .map(|r| (r.name, r.broadcast, r.track, r.kind))
            .collect();
        let row = |name: &str, broadcast: &str, track: &str, kind| {
            (
                name.to_owned(),
                broadcast.to_owned(),
                track.to_owned(),
                kind,
            )
        };
        assert_eq!(
            found,
            [
                row("source", "a.hang", "0.avc3", Kind::Video),
                row("audio", "a.hang", "1.aac", Kind::Audio),
                row("360p", "a.hang/transcode.hang", "video/360p", Kind::Video),
                row("480p", "a.hang/transcode.hang", "video/480p", Kind::Video),
            ]
        );
        assert_eq!(renditions("a.hang", &source, None).len(), 2);
    }
}
