//! One machine's share of a load test over several (../../fleet.mjs, which starts
//! this over SSH and talks to it through stdin and stdout, one JSON object a line).
//!
//! In:  a [`Plan`], then `{"ping":n}` at least every few seconds, a [`Start`], and
//!      `{"stop":true}` to end early.
//! Out: `{"hello":…}`, `{"pong":n,"at":ms}` with this machine's clock, and once a
//!      second and at the end a [`Report`] of everything measured so far.
//!
//! The coordinator's end of stdin is what keeps a worker alive: it stops when that
//! closes, and when nothing has come through it for [`SILENCE`], so a coordinator
//! that was killed or cut off leaves no viewers behind.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, watch};
use url::Url;

use crate::meter::{Meter, Stats, Window};
use crate::{hls, moq};

/// Longest wait for a line from the coordinator, which pings every second.
const SILENCE: Duration = Duration::from_secs(15);
/// Longest a stopping worker takes to say goodbye to its servers.
const GOODBYE: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    targets: Vec<Target>,
    /// Each viewer's first target, as an index into `targets`.
    viewers: Vec<usize>,
    /// Viewers to one UDP socket at most. Each has its own QUIC connection.
    per_socket: usize,
    moq_buffer_ms: f64,
    hls_buffer_ms: f64,
    /// A viewer who has had media and has been without it for this long joins again.
    give_up_ms: f64,
    /// The wait before joining again, or none to stay away.
    retry_ms: Option<u64>,
    /// The only authority to trust for `https://` relays, in PEM, where they have a
    /// test certificate.
    tls_root: Option<String>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Tier {
    Moq,
    Hls,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    tier: Tier,
    url: Url,
    /// The stream it serves: a viewer moves only between targets of one stream.
    stream: String,
    token: Option<String>,
    /// How far the stream's capture clock runs ahead of its pictures.
    #[serde(default)]
    lead_ms: f64,
    /// The report's group that its viewers' figures go to.
    group: usize,
}

/// When to watch, in this machine's Unix milliseconds.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    at: f64,
    ramp_ms: f64,
    from: f64,
    until: f64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Line {
    Ping { ping: u64 },
    Start { start: Start },
    Plan { plan: Plan },
    Stop { stop: bool },
}

#[derive(Serialize)]
struct Report<'a> {
    /// The last one, with the figures only a finished viewer has.
    done: bool,
    at: f64,
    groups: Vec<Group<'a>>,
    machine: Machine,
}

#[derive(Serialize)]
struct Group<'a> {
    /// Viewers that got media in the last second.
    playing: usize,
    #[serde(flatten)]
    stats: &'a Stats,
}

/// This machine's Unix time in milliseconds, with their fraction.
fn now() -> f64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0.0, |since| since.as_secs_f64() * 1000.0)
}

/// Writes one line to the coordinator. A coordinator that has gone away is noticed
/// on stdin, so a failed write is no matter.
fn say(line: &impl Serialize) {
    let mut out = std::io::stdout().lock();
    let _ = serde_json::to_writer(&mut out, line);
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

/// Reads the coordinator's lines on a thread of its own, so that pings are answered
/// at once however busy the viewers are. The channel closes when it is gone.
fn listen() -> mpsc::UnboundedReceiver<Line> {
    let (lines, received) = mpsc::unbounded_channel();
    let heard = Arc::new(Mutex::new(Instant::now()));
    let last = heard.clone();
    let sender = Arc::new(Mutex::new(Some(lines)));
    let silenced = sender.clone();
    std::thread::spawn(move || {
        while last.lock().unwrap().elapsed() < SILENCE {
            std::thread::sleep(Duration::from_secs(1));
        }
        silenced.lock().unwrap().take();
    });
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let at = now();
            *heard.lock().unwrap() = Instant::now();
            match serde_json::from_str(&line) {
                Ok(Line::Ping { ping }) => say(&serde_json::json!({ "pong": ping, "at": at })),
                Ok(line) => {
                    let sender = sender.lock().unwrap();
                    if sender.as_ref().is_none_or(|s| s.send(line).is_err()) {
                        break;
                    }
                }
                Err(error) => {
                    eprintln!("load worker: a line it cannot read: {error}");
                    break;
                }
            }
        }
        sender.lock().unwrap().take();
    });
    received
}

/// One thread's MoQ clients for one relay and token, each with a UDP socket of its own.
#[derive(Default)]
struct Clients {
    /// When the relay was last asked for its certificate, on this machine's clock.
    checked_at: f64,
    fingerprint: Option<String>,
    problem: Option<String>,
    /// By the viewer's place on its thread, over the viewers to a socket.
    made: HashMap<usize, moq_tokio::Client>,
}

/// Where a viewer runs: on which thread, and as which of its tier's viewers there.
#[derive(Clone, Copy)]
struct Place {
    thread: usize,
    nth: usize,
}

struct Shared {
    plan: Plan,
    places: Vec<Place>,
    /// By thread, and then by relay.
    relays: Vec<Vec<tokio::sync::Mutex<Clients>>>,
    /// Which relay serves each target.
    relay_of: Vec<Option<usize>>,
    http: reqwest::Client,
    /// `Plan::tls_root` in a file.
    root: Option<PathBuf>,
    tls: Option<rustls::ClientConfig>,
    stats: Vec<Mutex<Stats>>,
    /// When each viewer last got media, in Unix milliseconds.
    last_media: Vec<AtomicU64>,
}

impl Shared {
    fn new(plan: Plan, threads: usize) -> anyhow::Result<Self> {
        let mut relays: Vec<(&Url, &Option<String>)> = Vec::new();
        let relay_of: Vec<_> = plan
            .targets
            .iter()
            .map(|target| {
                if target.tier != Tier::Moq {
                    return None;
                }
                let relay = (&target.url, &target.token);
                Some(relays.iter().position(|r| *r == relay).unwrap_or_else(|| {
                    relays.push(relay);
                    relays.len() - 1
                }))
            })
            .collect();
        // Each tier spread over the threads by itself: a MoQ viewer costs several LL-HLS ones.
        let mut placed = [0, 0];
        let place = |&target: &usize| {
            let placed = &mut placed[usize::from(plan.targets[target].tier == Tier::Hls)];
            *placed += 1;
            Place {
                thread: (*placed - 1) % threads,
                nth: (*placed - 1) / threads,
            }
        };
        let places = plan.viewers.iter().map(place).collect();
        let relays = (0..threads)
            .map(|_| relays.iter().map(|_| Default::default()).collect())
            .collect();
        let secure = |t: &Target| t.tier == Tier::Hls && t.url.scheme() == "https";
        let tls = plan.targets.iter().any(secure).then(hls::tls);
        let groups = plan.targets.iter().map(|t| t.group + 1).max().unwrap_or(0);
        // Beside this program, in the directory that goes with it after the run.
        let root = plan.tls_root.as_ref().map(|pem| -> anyhow::Result<_> {
            let file = std::env::current_exe()?.with_file_name("root.pem");
            std::fs::write(&file, pem)?;
            Ok(file)
        });
        Ok(Self {
            places,
            root: root.transpose()?,
            relays,
            relay_of,
            http: hls::client(None)?,
            tls: tls.transpose()?,
            stats: (0..groups).map(|_| Default::default()).collect(),
            last_media: plan.viewers.iter().map(|_| AtomicU64::new(0)).collect(),
            plan,
        })
    }

    /// The client for `viewer` on the MoQ target `target`, and the URL to dial. A
    /// development relay (`http://`) is trusted by the certificate it names itself.
    /// moq-tokio would ask it for that on every dial; here it is asked once, and
    /// again after a viewer lost it at `lost_at`, in case it restarted with another.
    async fn dial(
        &self,
        target: usize,
        viewer: usize,
        lost_at: f64,
    ) -> anyhow::Result<(moq_tokio::Client, Url)> {
        let Target { url, token, .. } = &self.plan.targets[target];
        let Place { thread, nth } = self.places[viewer];
        let relay = self.relay_of[target].context("not a relay")?;
        let mut clients = self.relays[thread][relay].lock().await;
        let named = url.scheme() == "http";
        if named && (clients.checked_at == 0.0 || clients.checked_at < lost_at) {
            match self.fingerprint(url).await.map(Some) {
                Ok(new) if new == clients.fingerprint => clients.problem = None,
                Ok(new) => {
                    clients.made.clear();
                    clients.fingerprint = new;
                    clients.problem = None;
                }
                Err(error) => clients.problem = Some(format!("{error:#}")),
            }
            clients.checked_at = now();
        }
        if let Some(problem) = &clients.problem {
            anyhow::bail!("{problem}");
        }
        let socket = nth / self.plan.per_socket;
        if !clients.made.contains_key(&socket) {
            let root = self.root.clone().filter(|_| !named).map(Into::into);
            let new = moq::client(None, token.as_deref(), clients.fingerprint.clone(), root)?;
            clients.made.insert(socket, new);
        }
        let mut url = url.clone();
        if named {
            url.set_scheme("https").expect("http can become https");
        }
        Ok((clients.made[&socket].clone(), url))
    }

    async fn fingerprint(&self, url: &Url) -> anyhow::Result<String> {
        let ask = async {
            let response = self
                .http
                .get(url.join("/certificate.sha256")?)
                .send()
                .await?;
            anyhow::Ok(response.error_for_status()?.bytes().await?)
        };
        let body = tokio::time::timeout(Duration::from_secs(5), ask)
            .await
            .ok()
            .and_then(Result::ok)
            .context("the relay's certificate could not be read")?;
        Ok(String::from_utf8(body.to_vec())?.trim().to_string())
    }

    /// The target a viewer turns to after `target` failed it: the next one of the
    /// same tier and stream, or the same again.
    fn after(&self, target: usize) -> usize {
        let targets = &self.plan.targets;
        let old = &targets[target];
        (1..=targets.len())
            .map(|step| (target + step) % targets.len())
            .find(|&i| targets[i].tier == old.tier && targets[i].stream == old.stream)
            .unwrap_or(target)
    }

    /// Runs one viewer until the window ends or `stopped` changes. Its figures all go
    /// to the group of the target it started on, whichever it moves to.
    async fn view(&self, viewer: usize, start: Start, mut stopped: watch::Receiver<bool>) {
        let slot = start.ramp_ms * viewer as f64 / self.plan.viewers.len() as f64;
        let wait = (start.at + slot - now()).max(0.0);
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs_f64(wait / 1000.0)) => {}
            _ = stopped.wait_for(|stopped| *stopped) => return,
        }
        let first = self.plan.viewers[viewer];
        let Target { tier, group, .. } = self.plan.targets[first];
        let stats = &self.stats[group];
        stats.lock().unwrap().asked += 1;
        let buffer_ms = match tier {
            Tier::Moq => self.plan.moq_buffer_ms,
            Tier::Hls => self.plan.hls_buffer_ms,
        };
        let window = Window {
            from: start.from,
            until: start.until,
        };
        let mut meter = Meter::new(buffer_ms, window, now());
        let left = (start.until - now()).max(0.0);
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs_f64(left / 1000.0)) => {}
            _ = stopped.wait_for(|stopped| *stopped) => {}
            _ = self.sessions(viewer, first, &mut meter) => {}
        }
        meter.finish(stats, now());
    }

    /// Joins, and joins again whenever that fails or its media stops.
    async fn sessions(&self, viewer: usize, first: usize, meter: &mut Meter) {
        let stats = &self.stats[self.plan.targets[first].group];
        let last_media = &self.last_media[viewer];
        let mut target = first;
        let mut lost_at = 0.0;
        loop {
            let joined_at = now() as u64;
            let silent = async {
                loop {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    let last = last_media.load(Ordering::Relaxed);
                    if now() - last.max(joined_at) as f64 <= self.plan.give_up_ms {
                        continue;
                    }
                    if last >= joined_at {
                        return anyhow::anyhow!("the media stopped");
                    }
                    // One who had a picture does not wait `JOIN_TIMEOUT` for a relay that
                    // is dead too, as nothing answers there at all.
                    if last > 0 {
                        return anyhow::anyhow!("no media after joining again");
                    }
                }
            };
            let lead_ms = self.plan.targets[target].lead_ms;
            let media = |capture: f64, duration: f64, bytes: usize| {
                let arrival = now();
                last_media.store(arrival as u64, Ordering::Relaxed);
                meter.media(stats, capture - lead_ms, duration, arrival, bytes);
            };
            let error = tokio::select! {
                error = silent => error,
                error = self.session(viewer, target, lost_at, stats, media) => error,
            };
            stats.lock().unwrap().error(&format!("{error:#}"));
            let Some(retry_ms) = self.plan.retry_ms else {
                return;
            };
            lost_at = now();
            target = self.after(target);
            tokio::time::sleep(Duration::from_millis(retry_ms)).await;
            stats.lock().unwrap().rejoins += 1;
        }
    }

    async fn session(
        &self,
        viewer: usize,
        target: usize,
        lost_at: f64,
        stats: &Mutex<Stats>,
        mut media: impl FnMut(f64, f64, usize),
    ) -> anyhow::Error {
        let sound = |bytes: usize| stats.lock().unwrap().bytes += bytes as u64;
        let Target {
            tier, url, stream, ..
        } = &self.plan.targets[target];
        match tier {
            Tier::Moq => {
                let watched = async {
                    let (client, url) = self.dial(target, viewer, lost_at).await?;
                    let video = |capture, bytes| media(capture, 0.0, bytes);
                    moq::watch(&client, &url, stream, None, video, sound).await
                };
                watched
                    .await
                    .expect_err("a stream is watched until it fails")
            }
            Tier::Hls => {
                let client = match hls::client(self.tls.as_ref()) {
                    Ok(client) => client,
                    Err(error) => return error,
                };
                let failed = |error: &str| stats.lock().unwrap().error(error);
                hls::watch(&client, url, media, sound, failed).await
            }
        }
    }

    fn report(&self, done: bool) {
        let at = now();
        let mut playing = vec![0; self.stats.len()];
        for (viewer, last) in self.last_media.iter().enumerate() {
            if at - last.load(Ordering::Relaxed) as f64 <= 1_000.0 {
                playing[self.plan.targets[self.plan.viewers[viewer]].group] += 1;
            }
        }
        // Copied, so that no viewer waits for the coordinator to read.
        let stats: Vec<Stats> = self
            .stats
            .iter()
            .map(|s| s.lock().unwrap().clone())
            .collect();
        let groups = playing.into_iter().zip(&stats);
        say(&Report {
            done,
            at,
            groups: groups
                .map(|(playing, stats)| Group { playing, stats })
                .collect(),
            machine: Machine::read(),
        });
    }

    /// Runs one thread's viewers to their end.
    async fn thread(self: Arc<Self>, thread: usize, start: Start, stopped: watch::Receiver<bool>) {
        let mut viewers = tokio::task::JoinSet::new();
        let places = self.places.iter().enumerate();
        for (viewer, _) in places.filter(|(_, place)| place.thread == thread) {
            let (shared, stopped) = (self.clone(), stopped.clone());
            viewers.spawn(async move { shared.view(viewer, start, stopped).await });
        }
        viewers.join_all().await;
        let _ = tokio::time::timeout(GOODBYE / 2, self.goodbye(thread)).await;
    }

    /// Tells the relays the sessions ended, rather than leaving them to time them out.
    async fn goodbye(&self, thread: usize) {
        for relay in &self.relays[thread] {
            for (_, client) in relay.lock().await.made.drain() {
                client.close().await;
            }
        }
    }
}

/// Counters of the machine and this process, from /proc. Rates are the
/// coordinator's to take. What cannot be read is zero.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    /// Processor time of this worker, and of everything on the machine, in seconds.
    cpu_s: f64,
    machine_cpu_s: f64,
    rss_mb: f64,
    files: usize,
    /// Datagrams dropped because a socket's receive buffer was full, machine-wide.
    udp_drops: u64,
    /// Bytes received by the busiest network interface.
    received: u64,
}

impl Machine {
    fn read() -> Self {
        let read = |path| std::fs::read_to_string(path).unwrap_or_default();
        let number = |field: Option<&str>| field.and_then(|f| f.parse::<f64>().ok()).unwrap_or(0.0);
        // Linux counts these in hundredths of a second on every platform it matters on.
        const TICKS: f64 = 100.0;
        let stat = read("/proc/self/stat");
        // The fields after the command's name, which may hold spaces: 14 and 15 of all.
        let own = stat.rsplit(')').next().unwrap_or_default();
        let own = own.split_whitespace().skip(11).take(2);
        // user nice system idle iowait irq softirq steal
        let all = read("/proc/stat");
        let all = all.lines().next().unwrap_or_default();
        let all = all.split_whitespace().skip(1).take(8).enumerate();
        let busy = all.filter(|(i, _)| !matches!(i, 3 | 4));
        let status = read("/proc/self/status");
        let rss = status.lines().find_map(|line| line.strip_prefix("VmRSS:"));
        let snmp = read("/proc/net/snmp");
        let mut udp = snmp.lines().filter_map(|line| line.strip_prefix("Udp: "));
        let column = udp
            .next()
            .and_then(|names| names.split(' ').position(|name| name == "RcvbufErrors"));
        let drops = column.and_then(|column| udp.next()?.split(' ').nth(column));
        let received = read("/proc/net/dev")
            .lines()
            .filter_map(|line| line.trim().split_once(':'))
            .filter(|(name, _)| *name != "lo")
            .map(|(_, counters)| number(counters.split_whitespace().next()) as u64)
            .max();
        Self {
            cpu_s: own.map(|field| number(Some(field))).sum::<f64>() / TICKS,
            machine_cpu_s: busy.map(|(_, field)| number(Some(field))).sum::<f64>() / TICKS,
            rss_mb: number(rss.and_then(|rss| rss.split_whitespace().next())) / 1024.0,
            files: std::fs::read_dir("/proc/self/fd").map_or(0, |files| files.count()),
            udp_drops: number(drops) as u64,
            received: received.unwrap_or(0),
        }
    }
}

pub async fn run() -> anyhow::Result<()> {
    let mut lines = listen();
    let cpus = std::thread::available_parallelism().map_or(1, |n| n.get());
    // The machine's, where this process may be held to fewer.
    let stat = std::fs::read_to_string("/proc/stat").unwrap_or_default();
    let all = stat
        .lines()
        .skip(1)
        .filter(|l| l.starts_with("cpu"))
        .count();
    say(&serde_json::json!({ "hello": { "cpus": all } }));
    let Some(Line::Plan { plan }) = lines.recv().await else {
        anyhow::bail!("the first line has to be the plan");
    };
    let threads = cpus.min(plan.viewers.len()).max(1);
    let shared = Arc::new(Shared::new(plan, threads)?);
    let start = loop {
        match lines.recv().await {
            Some(Line::Start { start }) => break start,
            Some(Line::Stop { stop: true }) | None => return Ok(()),
            Some(_) => {}
        }
    };

    let (stop, stopped) = watch::channel(false);
    // A runtime to each thread instead of one over all: a viewer wakes for every frame,
    // and handing those wake-ups between threads took a quarter of the processor time.
    let mut viewers = tokio::task::JoinSet::new();
    for thread in 0..if shared.plan.viewers.is_empty() {
        0
    } else {
        threads
    } {
        let (shared, stopped) = (shared.clone(), stopped.clone());
        viewers.spawn_blocking(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?;
            runtime.block_on(shared.thread(thread, start, stopped));
            anyhow::Ok(())
        });
    }
    let mut every = tokio::time::interval(Duration::from_secs(1));
    // A worker without viewers only answers pings, until it is told to stop.
    let idle = viewers.is_empty();
    loop {
        tokio::select! {
            _ = every.tick() => {
                // Writing waits for the coordinator to read, which must not hold a viewer up.
                let shared = shared.clone();
                tokio::task::spawn_blocking(move || shared.report(false)).await?;
            }
            joined = viewers.join_next(), if !idle => match joined {
                Some(joined) => joined??,
                None => break,
            },
            line = lines.recv() => if !matches!(line, Some(Line::Ping { .. } | Line::Plan { .. })) {
                stop.send_replace(true);
                break;
            },
        }
    }
    // Whatever hangs from here on, a relay or a coordinator that no longer reads.
    std::thread::spawn(|| {
        std::thread::sleep(GOODBYE);
        std::process::exit(1);
    });
    while let Some(joined) = viewers.join_next().await {
        joined??;
    }
    shared.report(true);
    Ok(())
}
