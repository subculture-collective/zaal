//! Headless viewers for the load tests and the probe (deploy/probe): many in one
//! process, each on a session of its own.
//!
//! `switch-tv-load-viewer worker` is one machine's share of a run over several, for
//! ../fleet.mjs: worker.rs.
//!
//! Without that word it is the MoQ viewers of one stream, for ../load.mjs and the probe:
//!
//!   switch-tv-load-viewer --url <relay-url> --broadcast <name>
//!     --viewers <n> --ramp-ms <ms> --until-ms <unix-ms> [--bind <addr>]
//!
//! A relay that needs a token gets it from LOAD_TOKEN, out of the process list.
//! LOAD_TLS_ROOT names a PEM file of the only authority to trust, for a test relay.
//!
//! With `--url` given more than once, a viewer whose relay fails or sends no
//! picture for 2 s joins through the next one, and after the last the first again.
//!
//! Prints one tab-separated line per event, which ../meter.mjs turns into figures:
//!   start <viewer> <unix-ms>
//!   media <viewer> <capture-unix-ms> <duration-ms> <arrival-unix-ms>
//!   error <viewer> <unix-ms> <message>
//!   relay <viewer> <unix-ms> <index>   it joins that --url, counted from 0

use std::io::Write;
use std::net::SocketAddr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use tokio::sync::mpsc;
use url::Url;

mod hls;
mod meter;
mod moq;
mod worker;

/// How long a viewer with another relay to go to waits for a picture: as long as
/// the player lets one stall before it changes tier (LONG_STALL_MS in web/player).
const LONG_STALL: Duration = Duration::from_secs(2);

#[derive(Clone)]
struct Args {
    /// The relays to watch from, in the order a viewer tries them.
    urls: Vec<Url>,
    broadcast: String,
    viewers: u32,
    ramp: Duration,
    until_ms: u64,
    /// The local address to dial from; the load test gives loopback.
    bind: Option<SocketAddr>,
}

fn parse(mut args: impl Iterator<Item = String>) -> anyhow::Result<Args> {
    let (mut broadcast, mut viewers, mut ramp_ms, mut until_ms) = (None, None, None, None);
    let (mut urls, mut bind) = (Vec::new(), None);
    while let Some(flag) = args.next() {
        let value = args
            .next()
            .with_context(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--url" => urls.push(value.parse()?),
            "--broadcast" => broadcast = Some(value),
            "--viewers" => viewers = Some(value.parse()?),
            "--ramp-ms" => ramp_ms = Some(value.parse()?),
            "--until-ms" => until_ms = Some(value.parse()?),
            "--bind" => bind = Some(value.parse()?),
            _ => anyhow::bail!("unknown flag {flag}"),
        }
    }
    anyhow::ensure!(!urls.is_empty(), "--url is required");
    Ok(Args {
        urls,
        broadcast: broadcast.context("--broadcast is required")?,
        viewers: viewers.context("--viewers is required")?,
        ramp: Duration::from_millis(ramp_ms.context("--ramp-ms is required")?),
        until_ms: until_ms.context("--until-ms is required")?,
        bind,
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    moq_tokio::crypto::install_default();
    let mut words = std::env::args().skip(1).peekable();
    if words.next_if_eq("worker").is_some() {
        return worker::run().await;
    }
    let args = parse(words)?;
    let token = std::env::var("LOAD_TOKEN").ok();
    let client = moq::client(
        args.bind,
        token.as_deref(),
        None,
        std::env::var_os("LOAD_TLS_ROOT"),
    )?;

    let (lines, mut printed) = mpsc::unbounded_channel::<String>();
    let printer = std::thread::spawn(move || -> std::io::Result<()> {
        let mut out = std::io::BufWriter::new(std::io::stdout().lock());
        while let Some(line) = printed.blocking_recv() {
            writeln!(out, "{line}")?;
            if printed.is_empty() {
                out.flush()?;
            }
        }
        out.flush()
    });

    let mut viewers = tokio::task::JoinSet::new();
    for viewer in 0..args.viewers {
        let (client, args, lines) = (client.clone(), args.clone(), lines.clone());
        viewers.spawn(async move {
            tokio::time::sleep(args.ramp.mul_f64(viewer as f64 / args.viewers as f64)).await;
            let remaining = Duration::from_millis(args.until_ms.saturating_sub(now_ms()));
            let _ = lines.send(format!("start\t{viewer}\t{}", now_ms()));
            let patience = (args.urls.len() > 1).then_some(LONG_STALL);
            let watching = async {
                for relay in (0..args.urls.len()).cycle() {
                    let _ = lines.send(format!("relay\t{viewer}\t{}\t{relay}", now_ms()));
                    let video = |capture: f64, _| {
                        let now = now_ms();
                        let _ = lines.send(format!("media\t{viewer}\t{capture:.1}\t0\t{now}"));
                    };
                    let (url, name) = (&args.urls[relay], &args.broadcast);
                    let watched = moq::watch(&client, url, name, patience, video, |_| {});
                    // Watching only ends by failing.
                    if let Err(error) = watched.await {
                        let message = format!("{error:#}").replace(['\t', '\n'], " ");
                        let _ = lines.send(format!("error\t{viewer}\t{}\t{message}", now_ms()));
                    }
                    if args.urls.len() == 1 {
                        break;
                    }
                }
            };
            let _ = tokio::time::timeout(remaining, watching).await;
        });
    }
    drop(lines);
    while let Some(joined) = viewers.join_next().await {
        joined?;
    }
    // Tells the relay the sessions ended, rather than leaving it to time them out.
    client.close().await;
    printer.join().expect("the printer panicked")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn needs_every_flag() {
        let args = "--url http://relay --broadcast a.hang --viewers 3 --ramp-ms 10 --until-ms 20";
        let parsed = parse(args.split(' ').map(String::from)).unwrap();
        assert_eq!((parsed.viewers, parsed.until_ms), (3, 20));
        assert_eq!(parsed.urls, ["http://relay".parse().unwrap()]);
        assert_eq!(parsed.bind, None);
        assert!(parse(["--url".into(), "x".into()].into_iter()).is_err());
    }
}
