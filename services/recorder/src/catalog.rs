//! What the recorder reads from a stream's hang catalogs.

use std::time::SystemTime;

use serde_json::Value;
pub(crate) use switch_tv_media::catalog::{MOST_TRACKS, clock, plausible};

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

/// When a broadcast from the browser started (web/src/golive/publisher.ts). Its clock is the page's,
/// and one page can make many broadcasts, each a recording of its own.
fn started(catalog: &Value) -> Option<SystemTime> {
    let started = catalog["tv.subcult.zaal"]["started"].as_str()?;
    humantime::parse_rfc3339(started).ok()
}

/// The time a recording is named by. A streamer's browser writes the catalog itself, and the site
/// lists the newest names first, so a time that is yet to come is not taken: such a recording would
/// stay above everyone else's.
pub fn named_by(catalog: &Value, now: SystemTime) -> Option<SystemTime> {
    [started(catalog), clock(catalog)]
        .into_iter()
        .flatten()
        .find(|&start| start <= now || plausible(start, now))
}

/// Every track of a stream worth keeping: the source's video and audio, then the
/// rungs the transcoder lists in `<stream>/transcode.hang`. Entries the ladder
/// refers back to the source with (a `broadcast` of their own) are the source's.
/// An AV1 rung is left out: the H.264 one of its size holds the same picture, and
/// plays everywhere.
pub fn renditions(stream: &str, source: &Value, ladder: Option<&Value>) -> Vec<Rendition> {
    let mut found = Vec::new();
    for (kind, section, first) in [
        (Kind::Video, "video", "source"),
        (Kind::Audio, "audio", "audio"),
    ] {
        for (i, track) in tracks(source, section, |_| true).into_iter().enumerate() {
            let name = match i {
                0 => first.to_owned(),
                _ => folder(&format!("{first}-{track}")),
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
        for track in tracks(ladder, "video", |config| {
            let av1 = config["codec"]
                .as_str()
                .is_some_and(|codec| codec.starts_with("av01"));
            config["broadcast"].is_null() && !av1
        }) {
            let mut name = folder(track.rsplit('/').next().unwrap_or(&track));
            while found.iter().any(|r| r.name == name) {
                name = hashed_folder(&format!("ladder/{track}/{name}"));
            }
            found.push(Rendition {
                name,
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

// Keep the complete storage component within control/vod's renditionName.
fn folder(name: &str) -> String {
    if (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        name.to_owned()
    } else {
        hashed_folder(name)
    }
}

fn hashed_folder(name: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(name.as_bytes()));
    format!("track-{}", &digest[..24])
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use serde_json::json;

    #[test]
    fn folders_match_vod_contract() {
        let names: std::collections::BTreeMap<String, String> = serde_json::from_str(include_str!(
            "../../../control/vod/testdata/renditions.json"
        ))
        .unwrap();
        for (raw, expected) in names {
            assert_eq!(folder(&raw), expected, "{raw:?}");
        }
    }

    #[test]
    fn bounds_prefixed_tracks_and_disambiguates_ladder_names() {
        let source = json!({"video":{"renditions":{"0":{}, "123456789012345678901234567890":{}}}});
        let ladder = json!({"video":{"renditions":{"video/source":{}, "video/":{}}}});
        let found = renditions("a.hang", &source, Some(&ladder));
        let names: std::collections::HashSet<_> = found.iter().map(|r| &r.name).collect();
        assert_eq!(names.len(), 4);
        for name in names {
            assert_eq!(folder(name), *name);
        }
    }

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
    fn reads_when_a_browser_broadcast_started() {
        let catalog = json!({"tv.subcult.zaal": {"started": "2026-12-05T21:11:35.123Z"}});
        assert_eq!(started(&catalog), Some(at("2026-12-05T21:11:35.123Z")));
        // Streaming software gives none.
        assert_eq!(started(&json!({"sync": {}})), None);
        assert_eq!(
            started(&json!({"tv.subcult.zaal": {"started": "../"}})),
            None
        );
    }

    #[test]
    fn names_no_recording_by_a_time_to_come() {
        let now = at("2026-12-05T22:00:00Z");
        let zero = at("2026-12-05T05:45:27.793536Z");
        let named = |started: &str| {
            let clock = json!({"wall": 218612727793536u64});
            let catalog = json!({"tv.subcult.zaal": {"started": started}, "clock": clock});
            named_by(&catalog, now)
        };
        // A stream may have been live for weeks, and a computer's clock may be a little ahead.
        for believed in ["2026-11-05T21:11:35Z", "2026-12-05T22:10:00Z"] {
            assert_eq!(named(believed), Some(at(believed)));
        }
        assert_eq!(named("2099-01-01T00:00:00Z"), Some(zero));
        // Past the last year that can be written.
        let far = json!({"clock": {"wall": 1u64 << 60}});
        assert_eq!(named_by(&far, now), None);
    }

    #[test]
    fn records_the_source_its_sound_and_every_h264_rung() {
        // As the pinned moq CLI and transcode.sh write them.
        let source = json!({
            "video": {"renditions": {"0.avc3": {"codedHeight": 720}}},
            "audio": {"renditions": {"1.aac": {}}},
        });
        let ladder = json!({
            "video": {"renditions": {
                "0.avc3": {"broadcast": "."},
                "video/360p": {},
                "video/480p": {"codec": "avc3.4d001f"},
                "video/480p-av1": {"codec": "av01.0.08M.08"},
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
