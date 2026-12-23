//! Copies one live broadcast from our relay to another vendor's, over moq-transport draft 18.
//! `forwardd` (control/cmd/forwardd) runs one of these for each public broadcast and relay.
//!
//! Usage: switch-tv-forward <broadcast>
//!
//! The addresses come from the environment, because they carry tokens and a process list is
//! public: FORWARD_FROM is our relay, FORWARD_FROM_TOKEN a token to watch the broadcast there
//! (none if the relay is open), and FORWARD_TO the vendor's relay with its publish token in it.
//!
//! Prints `published` once the vendor's relay has the broadcast on offer. It ends when either
//! session or the broadcast ends, and when its standard input closes, which is how forwardd
//! stops it and what happens if forwardd dies.

use std::io::Read;

use anyhow::Context;
use moq_net::path::{Prefix, Prefixes};
use url::Url;

/// The version Cloudflare's relay speaks. Offering only this one keeps moq-lite, which other
/// moq-dev relays would choose, out of the way.
const VENDOR_VERSION: &str = "moq-transport-18";

struct Args {
    broadcast: String,
    from: Url,
    from_token: Option<String>,
    to: Url,
}

fn parse(
    mut args: impl Iterator<Item = String>,
    env: impl Fn(&str) -> Option<String>,
) -> anyhow::Result<Args> {
    let broadcast = args
        .next()
        .context("usage: switch-tv-forward <broadcast>")?;
    anyhow::ensure!(
        args.next().is_none(),
        "usage: switch-tv-forward <broadcast>"
    );
    // The address is left out of the error: it carries the publish token.
    let url = |name: &str| -> anyhow::Result<Url> {
        let value = env(name).with_context(|| format!("{name} is not set"))?;
        Url::parse(&value).with_context(|| format!("{name} is not an address"))
    };
    Ok(Args {
        broadcast,
        from: url("FORWARD_FROM")?,
        from_token: env("FORWARD_FROM_TOKEN").filter(|token| !token.is_empty()),
        to: url("FORWARD_TO")?,
    })
}

/// The broadcast and what is published beneath it, which is the transcoder's
/// `<broadcast>/transcode.hang`. Nothing else our relay announces may reach the vendor.
fn scope(broadcast: &str) -> anyhow::Result<Prefixes> {
    let prefix: Prefix = broadcast.parse()?;
    anyhow::ensure!(!prefix.is_empty(), "the broadcast has no name");
    let mut scope = Prefixes::new();
    scope.insert(prefix);
    Ok(scope)
}

/// `message` without the vendor's token, which the library may quote as part of the address.
fn redact(message: &str, to: &Url) -> String {
    let mut message = message.replace(to.as_str(), "the vendor's relay");
    let query = to.query().unwrap_or("").split('&');
    let values = query.filter_map(|pair| pair.split_once('=').map(|(_, value)| value));
    for secret in values.chain([to.path().trim_matches('/')]) {
        if !secret.is_empty() {
            message = message.replace(secret, "[redacted]");
        }
    }
    message
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = parse(std::env::args().skip(1), |name| std::env::var(name).ok())?;
    moq_tokio::crypto::install_default();
    let (stop, stopped) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read_to_end(&mut Vec::new());
        let _ = stop.send(());
    });
    let ended = forward(&args, async {
        let _ = stopped.await;
    })
    .await;
    // Exits here rather than returning: the thread above may still be waiting to read.
    if let Err(error) = ended {
        eprintln!("{}", redact(&format!("{error:#}"), &args.to));
        std::process::exit(1);
    }
    std::process::exit(0);
}

async fn forward(args: &Args, stop: impl Future<Output = ()>) -> anyhow::Result<()> {
    let scope = scope(&args.broadcast)?;
    let origin = moq_tokio::origin::spawn();

    let mut config = moq_tokio::connect::Config::default();
    config.websocket.enabled = Some(false);
    if let Some(token) = &args.from_token {
        config.tokens = vec![token.clone().try_into()?];
    }
    // Neither side reconnects by itself: forwardd starts a new process, which takes the
    // current token and asks first whether the stream is still public.
    let ours = config
        .init(Default::default())?
        .with_reconnect(false)
        .with_subscriber(origin.scope("", &scope)?);

    let mut config = moq_tokio::connect::Config::default();
    config.websocket.enabled = Some(false);
    config.version = vec![
        VENDOR_VERSION
            .parse()
            .map_err(|error| anyhow::anyhow!("{VENDOR_VERSION}: {error}"))?,
    ];
    // It only publishes: what the vendor announces never comes back to our relay.
    let vendor = config
        .init(Default::default())?
        .with_reconnect(false)
        .with_publisher(origin.consume().scope("", &scope)?);

    let from = ours.connect(args.from.clone());
    let to = vendor.connect(args.to.clone());
    let run = async {
        let from = async { from.clone().await.context("our relay") };
        let to = async { to.clone().await.context("the vendor's relay") };
        let (from, to) = tokio::try_join!(from, to)?;
        let mut broadcast = origin.consume().follow(args.broadcast.as_str(), None)?;
        let live = async {
            broadcast
                .available()
                .await
                .context("our relay refused the broadcast")?
                .context("the broadcast is not live")?;
            println!("published");
            // Another publisher taking over the name is still the same live broadcast.
            while broadcast.available().await?.is_some() {}
            anyhow::Ok(())
        };
        tokio::select! {
            ended = live => ended,
            ended = from.closed() => Err(closed(ended)).context("our relay"),
            ended = to.closed() => Err(closed(ended)).context("the vendor's relay"),
        }
    };
    let ended = tokio::select! {
        ended = run => ended,
        () = stop => Ok(()),
    };
    // Withdraws the broadcast before the session ends, so that the vendor drops it now and
    // not when the connection times out.
    let _ = to.close().await;
    let _ = from.close().await;
    vendor.close().await;
    ours.close().await;
    ended
}

fn closed(ended: moq_tokio::Result<()>) -> anyhow::Error {
    match ended {
        Ok(()) => anyhow::anyhow!("the session ended"),
        Err(error) => anyhow::Error::new(error).context("the session ended"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(name: &str) -> Option<String> {
        match name {
            "FORWARD_FROM" => Some("https://relay.example".into()),
            "FORWARD_TO" => Some("https://vendor.example/s3cret".into()),
            _ => None,
        }
    }

    #[test]
    fn reads_addresses_from_the_environment() {
        let args = parse(["alice.hang".into()].into_iter(), env).unwrap();
        assert_eq!(args.broadcast, "alice.hang");
        assert_eq!(args.to.path(), "/s3cret");
        assert!(args.from_token.is_none());
        assert!(parse(["alice.hang".into()].into_iter(), |_| None).is_err());
        assert!(parse([].into_iter(), env).is_err());
    }

    #[test]
    fn covers_one_broadcast_only() {
        let scope = scope("alice.hang").unwrap();
        assert!(scope.matches("alice.hang") && scope.matches("alice.hang/transcode.hang"));
        assert!(!scope.matches("alice.hang2") && !scope.matches("bob.hang"));
        // An empty name would cover every broadcast on the relay.
        assert!(super::scope("").is_err());
    }

    #[test]
    fn keeps_the_token_out_of_errors() {
        for address in [
            "https://vendor.example/s3cret",
            "https://vendor.example/live?jwt=s3cret",
        ] {
            let to = Url::parse(address).unwrap();
            for message in [format!("dialing {to}: refused"), "refused s3cret".into()] {
                let message = redact(&message, &to);
                assert!(!message.contains("s3cret"), "{message}");
            }
        }
    }
}
