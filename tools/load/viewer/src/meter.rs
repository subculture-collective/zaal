//! What a worker measures of its viewers: ../../meter.mjs's `HeadlessViewer`,
//! computed as the media arrives rather than from a line per frame, which would be
//! most of the traffic between the machines of a large run.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::Serialize;

/// A jump forward in capture time larger than this is media the viewer never got.
const SKIP_MS: f64 = 100.0;
/// A picture that stands still for longer than this is a freeze.
const FREEZE_MS: f64 = 200.0;

/// Counts of whole-millisecond samples. Histograms of several machines add up to
/// the histogram of all of them, which percentiles do not.
#[derive(Clone, Default, Serialize)]
#[serde(transparent)]
pub struct Histogram(BTreeMap<i64, u64>);

impl Histogram {
    pub fn add(&mut self, ms: f64) {
        *self.0.entry(ms.round() as i64).or_default() += 1;
    }
}

/// The figures of all viewers of one tier and server in this worker.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    /// Viewers that began joining, and those of them that got media.
    pub asked: u64,
    pub started: u64,
    /// Sessions beyond each viewer's first.
    pub rejoins: u64,
    /// Viewer start to first media, for each viewer that got any.
    pub startup_ms: Histogram,
    /// Capture to arrival, by this machine's clock.
    pub latency_ms: Histogram,
    pub bytes: u64,
    pub stalls: u64,
    /// How long each stall lasted.
    pub stall_ms: Histogram,
    /// Viewers by how often they stalled, known once they have finished.
    pub stalls_per_viewer: BTreeMap<u64, u64>,
    /// Viewers by how often their picture froze, and the longest freeze of each.
    pub freezes_per_viewer: BTreeMap<u64, u64>,
    pub longest_freeze_ms: Histogram,
    pub watched_ms: f64,
    pub stalled_ms: f64,
    pub skipped_ms: f64,
    pub errors: BTreeMap<String, u64>,
}

impl Stats {
    pub fn error(&mut self, message: &str) {
        *self.errors.entry(message.to_string()).or_default() += 1;
    }
}

/// When the measurement runs, in this machine's Unix milliseconds.
#[derive(Clone, Copy)]
pub struct Window {
    pub from: f64,
    pub until: f64,
}

/// One viewer, whose stalls are those of a player that holds `buffer_ms` of media:
/// meter.mjs explains the model.
pub struct Meter {
    buffer_ms: f64,
    window: Window,
    started_at: f64,
    first_at: Option<f64>,
    delay: Option<f64>,
    /// Where the media received so far ends, in capture time.
    end: Option<f64>,
    stalls: u64,
    stalled_ms: f64,
    skipped_ms: f64,
    /// When the picture on the screen was due to give way to the next one.
    shown_until: Option<f64>,
    freezes: u64,
    longest_freeze_ms: f64,
}

impl Meter {
    pub fn new(buffer_ms: f64, window: Window, started_at: f64) -> Self {
        Self {
            buffer_ms,
            window,
            started_at,
            first_at: None,
            delay: None,
            end: None,
            stalls: 0,
            stalled_ms: 0.0,
            skipped_ms: 0.0,
            shown_until: None,
            freezes: 0,
            longest_freeze_ms: 0.0,
        }
    }

    /// What the viewer sees. A stall is media that came late; a viewer who joins again
    /// at the live edge gets the next picture in time and has none, but was without a
    /// picture for as long as the media it missed.
    fn picture(&mut self, from: f64, until: f64) {
        if let Some(due) = self.shown_until
            && from - due > FREEZE_MS
        {
            self.freezes += 1;
            self.longest_freeze_ms = self.longest_freeze_ms.max(from - due);
        }
        self.shown_until = Some(self.shown_until.unwrap_or(0.0).max(until));
    }

    /// Media captured at `capture`, `duration` long (0 for one frame), arrived at
    /// `arrival` and took `bytes`.
    pub fn media(
        &mut self,
        stats: &Mutex<Stats>,
        capture: f64,
        duration: f64,
        arrival: f64,
        bytes: usize,
    ) {
        let mut stats = stats.lock().unwrap();
        stats.bytes += bytes as u64;
        if self.first_at.is_none() {
            self.first_at = Some(arrival);
            stats.started += 1;
            stats.startup_ms.add(arrival - self.started_at);
        }
        if arrival < self.window.from || arrival > self.window.until {
            return;
        }
        stats.latency_ms.add(arrival - capture);
        let delay = self.delay.get_or_insert(arrival - capture + self.buffer_ms);
        let late = arrival - (capture + *delay);
        if late > 0.0 {
            let stalled = late + self.buffer_ms;
            *delay += stalled;
            self.stalls += 1;
            self.stalled_ms += stalled;
            stats.stalls += 1;
            stats.stall_ms.add(stalled);
        }
        let shown = capture + *delay;
        self.picture(shown, shown + duration);
        if let Some(end) = self.end
            && capture - end > SKIP_MS
        {
            self.skipped_ms += capture - end;
        }
        self.end = Some(self.end.unwrap_or(0.0).max(capture + duration));
    }

    /// Adds what is known only at the end of the viewer, at `now` or the window's
    /// end, whichever is first.
    pub fn finish(mut self, stats: &Mutex<Stats>, now: f64) {
        let until = self.window.until.min(now);
        let Some(first_at) = self.first_at else {
            return;
        };
        let watched = until - self.window.from.max(first_at);
        if watched <= 0.0 {
            return;
        }
        let mut stats = stats.lock().unwrap();
        // Media that stopped coming: the player ran dry and stayed so.
        let dry = match (self.end, self.delay) {
            (Some(end), Some(delay)) => end + delay,
            _ => self.window.from,
        };
        if until > dry {
            self.stalls += 1;
            self.stalled_ms += until - dry;
            stats.stalls += 1;
            stats.stall_ms.add(until - dry);
        }
        self.shown_until.get_or_insert(self.window.from);
        self.picture(until, until);
        *stats.stalls_per_viewer.entry(self.stalls).or_default() += 1;
        *stats.freezes_per_viewer.entry(self.freezes).or_default() += 1;
        stats.longest_freeze_ms.add(self.longest_freeze_ms);
        stats.watched_ms += watched;
        stats.stalled_ms += self.stalled_ms.min(watched);
        stats.skipped_ms += self.skipped_ms.min(watched);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: Window = Window {
        from: 10_000.0,
        until: 20_000.0,
    };

    /// Gives a viewer a frame every 100 ms of capture time in each range, each
    /// `behind(capture)` ms later, and returns the figures.
    fn feed(ranges: &[(u32, u32)], behind: impl Fn(f64) -> f64) -> Stats {
        let stats = Mutex::new(Stats::default());
        let mut meter = Meter::new(300.0, WINDOW, 1_000.0);
        for &(from, to) in ranges {
            for capture in (from..to).step_by(100).map(f64::from) {
                meter.media(&stats, capture, 100.0, capture + behind(capture), 10);
            }
        }
        meter.finish(&stats, 30_000.0);
        stats.into_inner().unwrap()
    }

    // The same cases as load.test.mjs has for the Node meter.
    #[test]
    fn media_in_time_is_no_stall_and_only_the_window_is_measured() {
        let stats = feed(
            &[(2_000, 20_000)],
            |c| if c < 3_000.0 { 900.0 } else { 50.0 },
        );
        assert_eq!((stats.started, stats.stalls), (1, 0));
        assert_eq!(stats.startup_ms.0, BTreeMap::from([(1_900, 1)]));
        assert_eq!(stats.latency_ms.0.keys().collect::<Vec<_>>(), [&50]);
        assert_eq!(stats.watched_ms, 10_000.0);
        assert_eq!(stats.bytes, 1_800);
        assert_eq!(stats.freezes_per_viewer, BTreeMap::from([(0, 1)]));
    }

    #[test]
    fn media_later_than_the_buffer_is_one_stall() {
        let stats = feed(
            &[(10_000, 20_000)],
            |c| if c < 15_000.0 { 50.0 } else { 550.0 },
        );
        assert_eq!((stats.stalls, stats.stalled_ms), (1, 500.0));
        assert_eq!(stats.freezes_per_viewer, BTreeMap::from([(1, 1)]));
        assert_eq!(stats.stall_ms.0, BTreeMap::from([(500, 1)]));
        assert_eq!(stats.stalls_per_viewer, BTreeMap::from([(1, 1)]));
    }

    #[test]
    fn media_that_stops_stalls_the_rest_of_the_window() {
        let stats = feed(&[(10_000, 14_000)], |_| 50.0);
        assert_eq!((stats.stalls, stats.stalled_ms), (1, 20_000.0 - 14_350.0));
        assert_eq!(stats.freezes_per_viewer, BTreeMap::from([(1, 1)]));
        assert_eq!(stats.longest_freeze_ms.0, BTreeMap::from([(5_650, 1)]));
    }

    #[test]
    fn a_hole_in_capture_time_is_skipped_media() {
        let stats = feed(&[(10_000, 13_000), (14_000, 20_000)], |_| 50.0);
        assert_eq!((stats.stalls, stats.skipped_ms), (0, 1_000.0));
        // It is no stall, but the picture stood still.
        assert_eq!(stats.freezes_per_viewer, BTreeMap::from([(1, 1)]));
        assert_eq!(stats.longest_freeze_ms.0, BTreeMap::from([(1_000, 1)]));
    }

    #[test]
    fn a_viewer_without_media_never_started() {
        let stats = feed(&[], |_| 50.0);
        assert_eq!((stats.started, stats.watched_ms), (0, 0.0));
    }
}
