//! What the packager reads from a broadcast's hang catalog.

use serde_json::Value;
use switch_tv_media::catalog::MOST_TRACKS;
pub(crate) use switch_tv_media::catalog::{clock, plausible};

/// One video rendition to serve as an HLS variant.
#[derive(Clone, Debug, PartialEq)]
pub struct Rendition {
    /// Its path segment: `source`, or the rung's name, such as `360p`.
    pub name: String,
    pub broadcast: String,
    pub track: String,
    /// Whether this rendition's path also carries the stream's sound.
    pub audio: bool,
    /// Whether it is AV1, which reaches MediaMTX another way.
    pub av1: bool,
    height: u64,
}

/// Every video rendition of a stream: the source's own, then the rungs the
/// transcoder lists beside them in `<stream>/transcode.hang`, tallest first.
pub fn renditions(stream: &str, source: &Value, ladder: Option<&Value>) -> Vec<Rendition> {
    let mut found = videos(stream, source, |_| true);
    for (i, rendition) in found.iter_mut().enumerate() {
        if i == 0 {
            rendition.name = "source".to_owned();
            rendition.audio = source["audio"]["renditions"]
                .as_object()
                .is_some_and(|tracks| !tracks.is_empty());
        }
    }
    if let Some(ladder) = ladder {
        // An entry with a `broadcast` of its own refers back to the source.
        let broadcast = format!("{stream}/transcode.hang");
        let mut rungs = videos(&broadcast, ladder, |config| config["broadcast"].is_null());
        rungs.sort_by_key(|rung| std::cmp::Reverse(rung.height));
        found.extend(rungs);
    }
    found.truncate(MOST_TRACKS);
    found
}

fn videos(broadcast: &str, catalog: &Value, wanted: fn(&Value) -> bool) -> Vec<Rendition> {
    let Some(tracks) = catalog["video"]["renditions"].as_object() else {
        return Vec::new();
    };
    tracks
        .iter()
        .filter(|(_, config)| wanted(config))
        .map(|(track, config)| Rendition {
            name: path_segment(track.rsplit('/').next().unwrap_or(track)),
            broadcast: broadcast.to_owned(),
            track: track.clone(),
            audio: false,
            av1: config["codec"]
                .as_str()
                .is_some_and(|codec| codec.starts_with("av01")),
            height: config["codedHeight"].as_u64().unwrap_or(0),
        })
        .collect()
}

fn path_segment(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "_-.".contains(c) {
                c
            } else {
                '-'
            }
        })
        .collect()
}

/// The declared bitrate of the sound, for the multivariant playlist.
pub fn audio_bitrate(source: &Value) -> u64 {
    source["audio"]["renditions"]
        .as_object()
        .and_then(|tracks| tracks.values().next()?["bitrate"].as_u64())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // As the pinned moq CLI writes them.
    fn source() -> Value {
        json!({
            "video": {"renditions": {"0.avc3": {"codedHeight": 720}}},
            "audio": {"renditions": {"1.aac": {"bitrate": 129420}}},
        })
    }

    fn named(found: &[Rendition]) -> Vec<(&str, &str, &str, bool)> {
        found
            .iter()
            .map(|r| (&*r.name, &*r.broadcast, &*r.track, r.audio))
            .collect()
    }

    #[test]
    fn serves_the_source_and_every_rung() {
        let ladder = json!({"video": {"renditions": {
            "0.avc3": {"broadcast": ".", "codedHeight": 720},
            "video/360p": {"codedHeight": 360},
            "video/480p": {"codedHeight": 480},
        }}});
        assert_eq!(
            named(&renditions("a.hang", &source(), Some(&ladder))),
            [
                ("source", "a.hang", "0.avc3", true),
                ("480p", "a.hang/transcode.hang", "video/480p", false),
                ("360p", "a.hang/transcode.hang", "video/360p", false),
            ]
        );
        assert_eq!(audio_bitrate(&source()), 129420);
    }

    #[test]
    fn lists_an_av1_rung_after_the_h264_one_of_its_size() {
        let ladder = json!({"video": {"renditions": {
            "video/360p": {"codec": "avc3.4d001e", "codedHeight": 360},
            "video/720p-av1": {"codec": "av01.0.08M.08", "codedHeight": 720},
            "video/720p": {"codec": "avc3.4d0020", "codedHeight": 720},
        }}});
        let found = renditions("a.hang", &source(), Some(&ladder));
        let names: Vec<_> = found.iter().map(|r| (&*r.name, r.av1)).collect();
        assert_eq!(
            names,
            [
                ("source", false),
                ("720p", false),
                ("720p-av1", true),
                ("360p", false)
            ]
        );
    }

    #[test]
    fn serves_the_source_alone_without_a_ladder() {
        assert_eq!(
            named(&renditions("a.hang", &source(), None)),
            [("source", "a.hang", "0.avc3", true)]
        );
        assert!(renditions("a.hang", &json!({}), None).is_empty());
        let many: serde_json::Map<_, _> = (0..99).map(|i| (i.to_string(), json!({}))).collect();
        let source = json!({"video": {"renditions": many}});
        assert_eq!(renditions("a.hang", &source, None).len(), MOST_TRACKS);
    }
}
