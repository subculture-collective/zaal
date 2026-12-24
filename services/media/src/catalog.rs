//! Wall-clock timing in hang catalogs.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

/// The moq epoch, 2020-01-01T00:00:00Z, in Unix seconds.
const MOQ_EPOCH: u64 = 1_577_836_800;

/// How far a frame's capture time may be from now and still be believed. WHIP
/// from OBS 33 comes out decades off (services/ingest/README.md). The player
/// draws the same line (web/player/clock.ts).
const PLAUSIBLE: Duration = Duration::from_secs(60 * 60);

/// The most tracks of one stream that are recorded or served at a time. Each is a process here,
/// and a streamer who goes live from a browser writes the catalog themselves (control/golive).
/// A full ladder beside its source has fewer than ten.
pub const MOST_TRACKS: usize = 16;

/// The wall-clock time of presentation time zero: `sync.clock`, or the root
/// `clock` of older publishers, as web/player/clock.ts reads it.
pub fn clock(catalog: &Value) -> Option<SystemTime> {
    [&catalog["sync"]["clock"], &catalog["clock"]]
        .into_iter()
        .find_map(|clock| {
            let wall = clock["wall"].as_u64()?;
            let timescale = match &clock["timescale"] {
                Value::Null => 1_000_000,
                scale => scale.as_u64().filter(|&scale| scale > 0)?,
            };
            let micros = u128::from(wall) * 1_000_000 / u128::from(timescale);
            let since = Duration::from_micros(micros.try_into().ok()?);
            UNIX_EPOCH
                .checked_add(Duration::from_secs(MOQ_EPOCH))?
                .checked_add(since)
        })
}

pub fn plausible(capture: SystemTime, now: SystemTime) -> bool {
    let off = capture
        .duration_since(now)
        .unwrap_or_else(|early| early.duration());
    off <= PLAUSIBLE
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(text: &str) -> SystemTime {
        humantime::parse_rfc3339(text).unwrap()
    }

    #[test]
    fn reads_the_clock_where_either_publisher_writes_it() {
        let capture = at("2026-12-05T05:45:27.793536Z");
        let current =
            json!({"sync": {"clock": {"wall": 218612727793536u64, "timescale": 1000000}}});
        let older = json!({"clock": {"wall": 218612727793536u64}});
        assert_eq!(clock(&current), Some(capture));
        assert_eq!(clock(&older), Some(capture));
        assert_eq!(clock(&json!({})), None);
        assert_eq!(clock(&json!({"clock": {"wall": 1, "timescale": 0}})), None);
    }

    #[test]
    fn believes_a_clock_within_an_hour() {
        let now = at("2026-12-05T00:00:00Z");
        assert!(plausible(at("2026-12-04T23:59:57Z"), now));
        assert!(plausible(at("2026-12-05T00:00:03Z"), now));
        assert!(!plausible(at("2020-01-01T00:00:00Z"), now));
    }

    #[test]
    fn prefers_sync_and_falls_back_when_invalid() {
        let epoch = at("2020-01-01T00:00:00Z");
        let mut catalog = json!({"sync":{"clock":{"wall":3,"timescale":2}}, "clock":{"wall":1}});
        assert_eq!(clock(&catalog), Some(epoch + Duration::from_millis(1500)));
        catalog["sync"]["clock"]["timescale"] = json!(0);
        assert_eq!(clock(&catalog), Some(epoch + Duration::from_micros(1)));
        assert_eq!(
            clock(&json!({"clock":{"wall":u64::MAX,"timescale":1}})),
            None
        );
    }

    #[test]
    fn includes_exactly_one_hour_in_either_direction() {
        let now = at("2026-12-05T00:00:00Z");
        let hour = Duration::from_secs(3600);
        let beyond = hour + Duration::from_micros(1);
        assert!(plausible(now - hour, now));
        assert!(plausible(now + hour, now));
        assert!(!plausible(now - beyond, now));
        assert!(!plausible(now + beyond, now));
    }
}
