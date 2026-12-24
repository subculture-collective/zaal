//! One copy pipeline per rendition, `moq export fmp4 | ffmpeg -c copy` into
//! MediaMTX, started and stopped as the stream's catalogs say.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout, timeout_at};

use crate::catalog::{self, Rendition};
use crate::origin::{App, Calibration, Served, Status, ticks};
use crate::splice::{self, Splice};
use crate::{hls, mp4};

/// How long a segment's date, which MediaMTX takes from the media's arrival, may
/// differ from the capture time of the keyframe matched in it. Tells apart two
/// identical keyframes of a still picture. [`settle`] handles a stream whose dates
/// are further off.
const EARLY: Duration = Duration::from_millis(500);
const LATE: Duration = Duration::from_millis(1500);

/// How long a rendition whose broadcast finished waits to be copied again. A
/// publisher can keep a finished broadcast readable for a while (`moq import
/// srt` does for 30 s unless given `--linger 0s`, as services/ingest gives it),
/// and a copy of it ends at once.
const RETRY: Duration = Duration::from_secs(3);

/// How long a copy runs before its end no longer counts as another failure in a row.
const STEADY: Duration = Duration::from_secs(10);

/// The longest wait before a copy that keeps failing is started again.
const LONGEST_WAIT: Duration = Duration::from_secs(30);

/// How long a rung whose transcoder failed waits for another to carry it on. With a
/// standby the next export starts when the last one ends and has a picture within a
/// group, 1 s; without one, a player's 2 s or so of buffer are gone by then anyway.
const TAKEOVER: Duration = Duration::from_secs(3);

/// Keeps the renditions of one configured stream flowing into MediaMTX.
pub async fn supervise(app: Arc<App>, index: usize) {
    let stream = &app.config.streams[index];
    let ladder_name = format!("{}/transcode.hang", stream.name);
    let mut running: Vec<Running> = Vec::new();
    let mut failing = Failing::default();
    loop {
        for ended in running.extract_if(.., |copy| copy.task.is_finished()) {
            let name = &ended.served.rendition.name;
            match ended.task.await {
                Ok(true) => failing.forget(name),
                _ => failing.ended(name, ended.started, Instant::now()),
            }
        }
        // Whether the ladder has appeared, or the stream gets none.
        let mut laddered = stream.source_only;
        if let Some(source) = fetch_catalog(&app, &stream.name, Duration::from_secs(3)).await {
            let ladder = match stream.source_only {
                true => None,
                false => fetch_catalog(&app, &ladder_name, Duration::from_secs(2)).await,
            };
            laddered |= ladder.is_some();
            let desired: Vec<Served> = catalog::renditions(&stream.name, &source, ladder.as_ref())
                .into_iter()
                .filter(|rendition| !rendition.av1 || app.config.mediamtx_rtmp.is_some())
                .map(|rendition| {
                    let from = match rendition.broadcast == stream.name {
                        true => Some(&source),
                        false => ladder.as_ref(),
                    };
                    Served {
                        zero: from.and_then(catalog::clock),
                        rendition,
                    }
                })
                .collect();
            // Stop what a catalog read just now no longer lists. A catalog that
            // could not be read stops nothing: an export ends with its broadcast.
            running.retain_mut(|copy| {
                let rendition = &copy.served.rendition;
                let read = rendition.broadcast == stream.name || ladder.is_some();
                let listed = desired.iter().find(|d| d.rendition == *rendition);
                match listed {
                    Some(now) => copy.served.zero = now.zero,
                    None if read => {
                        copy.task.abort();
                        failing.ended(&rendition.name, copy.started, Instant::now());
                    }
                    None => {}
                }
                listed.is_some() || !read
            });
            for served in desired {
                let name = &served.rendition.name;
                let now = Instant::now();
                if running.iter().all(|r| &r.served.rendition.name != name)
                    && failing.may_start(name, now)
                {
                    let task = tokio::spawn(pipeline(
                        app.clone(),
                        stream.name.clone(),
                        served.rendition.clone(),
                    ));
                    running.push(Running {
                        served,
                        started: now,
                        task,
                    });
                }
            }
            app.set_audio_bitrate(&stream.name, catalog::audio_bitrate(&source));
        } else {
            // The stream is gone, and one that comes back starts at once.
            failing = Failing::default();
        }
        laddered |= running
            .iter()
            .any(|r| r.served.rendition.broadcast == ladder_name);
        let status = (!running.is_empty()).then(|| Status {
            laddered,
            renditions: running.iter().map(|r| r.served.clone()).collect(),
        });
        app.set_status(&stream.name, status);
        sleep(Duration::from_secs(1)).await;
    }
}

/// A rendition's copy. Its task says whether the broadcast finished rather than failed.
struct Running {
    served: Served,
    started: Instant,
    task: JoinHandle<bool>,
}

/// The renditions whose copy failed soon after it started: how often in a row, and when
/// the next may start. A streamer's browser writes the catalog itself and can list tracks
/// that do not exist, and starting ffmpeg for each of them every second costs everyone.
#[derive(Default)]
struct Failing(HashMap<String, (u32, Instant)>);

impl Failing {
    /// Notes that a copy ended without its broadcast finishing.
    fn ended(&mut self, name: &str, started: Instant, now: Instant) {
        if now - started >= STEADY {
            return self.forget(name);
        }
        let (times, next) = self.0.entry(name.to_owned()).or_insert((0, now));
        // The first one starts again at once: the relay may have restarted.
        let wait = match *times {
            0 => Duration::ZERO,
            times => Duration::from_secs(1 << times.min(5)).min(LONGEST_WAIT),
        };
        *times += 1;
        *next = now + wait;
    }

    fn forget(&mut self, name: &str) {
        self.0.remove(name);
    }

    fn may_start(&self, name: &str, now: Instant) -> bool {
        self.0.get(name).is_none_or(|&(_, next)| now >= next)
    }
}

/// Copies one rendition into MediaMTX until its broadcast ends, and calibrates
/// it so that the origin can serve it. Says whether the broadcast finished.
async fn pipeline(app: Arc<App>, stream: String, rendition: Rendition) -> bool {
    let path = format!("{stream}/{}", rendition.name);
    // Withdraws the rendition however this task ends, an abort included.
    let _withdraw = Withdraw(&app, &path);
    let (mut copy, input) = match start_copy(&app, &path, &rendition) {
        Ok(started) => started,
        Err(error) => {
            eprintln!("packager: {path}: {error}");
            return false;
        }
    };
    println!(
        "packager: {path} <- {} {}",
        rendition.broadcast, rendition.track
    );
    // Only a rung can have two publishers of the same groups.
    let rung = rendition.broadcast != stream;
    let finished = tokio::select! {
        fed = feed(&app, &path, &rendition, rung, input) => {
            // Let ffmpeg pass on what it still holds.
            let _ = timeout(Duration::from_secs(2), copy.wait()).await;
            fed.unwrap_or_else(|error| {
                eprintln!("packager: {path}: {error}");
                false
            })
        }
        _ = copy.wait() => false,
        () = keep_calibrated(&app, &stream, &path, &rendition) => false,
    };
    println!("packager: {path} stopped");
    if finished {
        // Withdrawn now; the supervisor starts it again once this task ends.
        app.set_calibration(&path, None);
        sleep(RETRY).await;
    }
    finished
}

struct Withdraw<'a>(&'a App, &'a str);

impl Drop for Withdraw<'_> {
    fn drop(&mut self) {
        self.0.set_calibration(self.1, None);
    }
}

/// Passes a rendition from the relay to its copy until its broadcast ends, and says
/// whether it finished rather than failed. A rung whose transcoder failed goes on in
/// the same copy once another transcoder has it, so its playlist never ends.
async fn feed(
    app: &App,
    path: &str,
    rendition: &Rendition,
    rung: bool,
    mut copy: ChildStdin,
) -> Result<bool, String> {
    let mut splice = Splice::default();
    let mut deadline = None;
    loop {
        let (mut export, mut media) = start_export(app, rendition)?;
        loop {
            let next = splice::piece(&mut media);
            let piece = match deadline {
                Some(deadline) => timeout_at(deadline, next)
                    .await
                    .map_err(|_| "the rung ended, and no other transcoder took it over")?,
                None => next.await,
            };
            let Some(piece) = piece else { break };
            if splice.takes(&piece)? {
                copy.write_all(&piece)
                    .await
                    .map_err(|e| format!("write to ffmpeg: {e}"))?;
                if deadline.take().is_some() {
                    println!("packager: {path} goes on from another transcoder");
                }
            }
        }
        // Or one that sent something unreadable would wait for ever to send the rest.
        drop(media);
        let finished = export.wait().await.is_ok_and(|status| status.success());
        if finished || !rung {
            return Ok(finished);
        }
        splice.interrupt();
        match deadline {
            None => deadline = Some(tokio::time::Instant::now() + TAKEOVER),
            // Not again at once: nobody has the rung.
            Some(_) => sleep(Duration::from_millis(100)).await,
        }
    }
}

/// `moq export` of one video rendition, with the sound if it carries it. Spike S3
/// exported MPEG-TS, but `export ts` cannot select a rendition, and the ladder's
/// catalog lists several.
fn start_export(
    app: &App,
    rendition: &Rendition,
) -> Result<(Child, BufReader<ChildStdout>), String> {
    let mut export = app.moq(&rendition.broadcast);
    export.args(["export", "--video-name", &rendition.track]);
    if !rendition.audio {
        export.args(["--audio", "off"]);
    }
    let mut export = export
        // One fragment a frame: the default holds each group of one second.
        .args(["fmp4", "--fragment-duration", "1ms"])
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("start moq: {e}"))?;
    let media = export.stdout.take().ok_or("moq has no output")?;
    Ok((export, BufReader::new(media)))
}

/// ffmpeg, which remuxes what it is given (no re-encode) into MediaMTX over SRT, or for
/// AV1 over RTMP, since MPEG-TS has no agreed way to carry it.
fn start_copy(app: &App, path: &str, rendition: &Rendition) -> Result<(Child, ChildStdin), String> {
    let (format, target) = match app.config.mediamtx_rtmp.filter(|_| rendition.av1) {
        Some(port) => ("flv", format!("rtmp://127.0.0.1:{port}/{path}")),
        None => (
            "mpegts",
            format!(
                "srt://127.0.0.1:{}?streamid=publish:{path}&latency=120000",
                app.config.mediamtx_srt
            ),
        ),
    };
    let mut copy = Command::new("ffmpeg")
        // Errors only: the bitstream filter warns about the empty parameter sets
        // of an `avc3` rendition, which carries them in the stream instead.
        .args(["-hide_banner", "-loglevel", "error", "-fflags", "nobuffer"])
        // Keeps the timestamps' spacing, gaps included, as they were captured.
        .args(["-copyts", "-f", "mp4", "-i", "pipe:0"])
        .args(["-map", "0:v:0", "-map", "0:a?"])
        .args(["-c", "copy", "-f", format])
        .arg(target)
        .stdin(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("start ffmpeg: {e}"))?;
    let input = copy.stdin.take().ok_or("ffmpeg has no input")?;
    Ok((copy, input))
}

/// Calibrates a rendition, and again whenever MediaMTX starts cutting it anew.
async fn keep_calibrated(app: &App, stream: &str, path: &str, rendition: &Rendition) {
    let mut doubt = None;
    loop {
        if let Some(calibration) = calibrate(app, stream, path, rendition, &mut doubt).await {
            let instance = calibration.instance.clone();
            app.set_calibration(path, Some(calibration));
            println!("packager: {path} ready");
            loop {
                sleep(Duration::from_secs(2)).await;
                if app.instance(path).await.is_some_and(|now| now != instance) {
                    break;
                }
            }
            app.set_calibration(path, None);
            doubt = None;
        }
        sleep(Duration::from_millis(500)).await;
    }
}

/// MediaMTX counts a path's timestamps from wherever it joined. A keyframe is
/// copied byte for byte, so finding one from the relay in MediaMTX's parts gives
/// the difference between its timeline and MoQ's.
async fn calibrate(
    app: &App,
    stream: &str,
    path: &str,
    rendition: &Rendition,
    doubt: &mut Option<Match>,
) -> Option<Calibration> {
    let index = app.index(path).await?;
    let (captured, tail) = newest_keyframe(app, rendition).await?;
    // Time for the keyframe to reach a part of MediaMTX's.
    sleep(Duration::from_millis(700)).await;
    let playlist = app
        .mediamtx_text(&format!("{path}/{}", index.video_uri))
        .await?;
    let zero = app.zero(stream, &rendition.name);
    let capture = zero
        .and_then(|zero| zero.checked_add(Duration::from_micros(captured)))
        .filter(|&capture| catalog::plausible(capture, SystemTime::now()));
    let mut matches = Vec::new();
    for (part, arrived) in hls::independent_parts(&playlist) {
        let media = app.mediamtx_bytes(&format!("{path}/{part}")).await?;
        let Some(found) = mp4::presentation_time_of(&media, &tail) else {
            continue;
        };
        let timescale = app.timescale(path, part).await?;
        // The relay's timestamps are in microseconds.
        let ours = i64::try_from((u128::from(captured) * 9 + 50) / 100).ok()?;
        matches.push(Match {
            captured,
            shift: ours - ticks(found, timescale),
            near: capture.is_none_or(|capture| {
                arrived
                    .is_some_and(|arrived| arrived >= capture - EARLY && arrived <= capture + LATE)
            }),
        });
    }
    Some(Calibration {
        at: Instant::now(),
        instance: hls::map_uri(&playlist)?.split('_').next()?.to_owned(),
        shift: settle(&matches, doubt)?,
    })
}

/// One of MediaMTX's parts that holds the keyframe looked for.
#[derive(Clone, Copy)]
struct Match {
    /// The keyframe's timestamp at the relay, in microseconds.
    captured: u64,
    /// The [`Calibration::shift`] it gives.
    shift: i64,
    /// Whether the part's date fits the keyframe's capture time.
    near: bool,
}

/// The shift to use: that of the first match whose date fits. A publisher whose first
/// frame was late has its clock ahead for the whole stream, and then no date fits. So
/// a keyframe found in one part alone counts too, once another one gave the same shift.
/// `doubt` is the keyframe that waits for that.
fn settle(matches: &[Match], doubt: &mut Option<Match>) -> Option<i64> {
    if let Some(sure) = matches.iter().find(|found| found.near) {
        return Some(sure.shift);
    }
    let alone = match matches {
        [alone] => Some(*alone),
        _ => None,
    };
    let before = std::mem::replace(doubt, alone)?;
    let alone = alone?;
    if before.captured == alone.captured {
        *doubt = Some(before);
        return None;
    }
    // RTMP counts milliseconds, so the two can differ a little.
    (before.shift.abs_diff(alone.shift) < 9_000).then_some(alone.shift)
}

/// The presentation time, in microseconds, of the keyframe that opens the newest
/// group of a rendition, and the last bytes of its picture.
async fn newest_keyframe(app: &App, rendition: &Rendition) -> Option<(u64, Vec<u8>)> {
    let mut fetch = app
        .moq(&rendition.broadcast)
        .args(["fetch", "--json", &rendition.track])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // The newest group is usually still open, so only its first frame is read.
    let mut lines = BufReader::new(fetch.stdout.take()?).lines();
    let line = timeout(Duration::from_secs(3), lines.next_line())
        .await
        .ok()?
        .ok()??;
    keyframe(&line)
}

/// Reads one line of `moq fetch --json`: a hang "legacy" frame is its timestamp,
/// a QUIC varint, and the picture.
fn keyframe(line: &str) -> Option<(u64, Vec<u8>)> {
    let frame: Value = serde_json::from_str(line).ok()?;
    if frame["frame"] != 0 {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(frame["payload"].as_str()?)
        .ok()?;
    let length = 1usize << (bytes.first()? >> 6);
    let timestamp = bytes
        .get(1..length)?
        .iter()
        .fold(u64::from(bytes[0] & 0x3f), |value, &b| {
            value << 8 | u64::from(b)
        });
    let picture = &bytes[length..];
    // Long enough to be this picture's alone. Both Annex B and length-prefixed
    // pictures end in their last slice, which the copy leaves as it is.
    let tail = &picture[picture.len().saturating_sub(256)..];
    (!tail.is_empty()).then(|| (timestamp, tail.to_vec()))
}

async fn fetch_catalog(app: &App, broadcast: &str, wait: Duration) -> Option<Value> {
    let fetch = app
        .moq(broadcast)
        .args(["fetch", "catalog.json"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // A fetch waits for a broadcast that is not there; the timeout drops it.
    let output = timeout(wait, fetch.wait_with_output()).await.ok()?.ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_fetched_keyframe() {
        // Timestamp 256021333 us as a 4-byte varint, then the picture.
        let mut bytes = vec![0x8f, 0x42, 0x93, 0x55];
        bytes.extend(b"picture");
        let payload = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let line = format!(r#"{{"group":1,"frame":0,"size":11,"payload":"{payload}"}}"#);
        assert_eq!(keyframe(&line), Some((256_021_333, b"picture".to_vec())));
        assert_eq!(
            keyframe(&line.replace(r#""frame":0"#, r#""frame":3"#)),
            None
        );
        assert_eq!(keyframe(r#"{"frame":0,"payload":"jw=="}"#), None);
        assert_eq!(keyframe("not json"), None);
    }

    /// The seconds at which a copy starts within 30 s, when it runs `lasts` seconds and the
    /// supervisor looks once a second.
    fn starts(failing: &mut Failing, begin: Instant, lasts: u64) -> Vec<u64> {
        let mut starts = Vec::new();
        let mut running = None;
        for second in 0..30 {
            let now = begin + Duration::from_secs(second);
            if let Some(started) = running.take_if(|&mut at| now >= at + Duration::from_secs(lasts))
            {
                failing.ended("ghost", started, now);
            }
            if running.is_none() && failing.may_start("ghost", now) {
                running = Some(now);
                starts.push(second);
            }
        }
        starts
    }

    #[test]
    fn a_track_that_does_not_exist_is_tried_less_and_less() {
        let mut failing = Failing::default();
        let begin = Instant::now();
        assert_eq!(starts(&mut failing, begin, 1), [0, 1, 4, 9, 18]);
        // For as long as the stream is live, and never less often than this.
        let later = begin + Duration::from_secs(3600);
        for _ in 0..40 {
            failing.ended("ghost", later, later);
        }
        assert!(!failing.may_start("ghost", later + LONGEST_WAIT - Duration::from_secs(1)));
        assert!(failing.may_start("ghost", later + LONGEST_WAIT));
        // It keeps no other rendition waiting.
        assert!(failing.may_start("source", later));
    }

    #[test]
    fn a_copy_that_ran_for_a_while_starts_again_at_once() {
        let mut failing = Failing::default();
        assert_eq!(starts(&mut failing, Instant::now(), 10), [0, 10, 20]);
    }

    fn found(captured: u64, shift: i64, near: bool) -> Match {
        Match {
            captured,
            shift,
            near,
        }
    }

    #[test]
    fn a_date_tells_identical_keyframes_apart() {
        let still = [found(3, 0, false), found(3, 90_000, true)];
        assert_eq!(settle(&still, &mut None), Some(90_000));
    }

    #[test]
    fn a_clock_that_is_ahead_takes_two_keyframes() {
        let mut doubt = None;
        assert_eq!(settle(&[found(3, 500, false)], &mut doubt), None);
        assert_eq!(settle(&[], &mut None), None);
        // The same keyframe again says nothing new.
        assert_eq!(settle(&[found(3, 500, false)], &mut doubt), None);
        assert_eq!(settle(&[found(4, 545, false)], &mut doubt), Some(545));
    }

    #[test]
    fn a_picture_that_stops_moving_is_not_mistaken() {
        // The newest keyframe is not in a part yet, and the one before it looks the same.
        let mut doubt = None;
        assert_eq!(settle(&[found(3, 90_000, false)], &mut doubt), None);
        // Next time there are two of them.
        let still = [found(4, 180_000, false), found(4, 90_000, false)];
        assert_eq!(settle(&still, &mut doubt), None);
        // It moves again.
        assert_eq!(settle(&[found(5, 0, false)], &mut doubt), None);
        assert_eq!(settle(&[found(6, 0, false)], &mut doubt), Some(0));
    }
}
