//! A headless MoQ viewer: a session of its own on the relay, which reads the
//! broadcast's catalog, subscribes to its first video and audio renditions at the
//! live edge, as a player does, and decodes nothing.

use std::ffi::OsString;
use std::net::SocketAddr;
use std::time::Duration;

use anyhow::Context;
use hang::catalog::{Clock, Container};
use moq_net::track;
use url::Url;

/// How long a viewer waits for the relay, the broadcast and its catalog.
const JOIN_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a late group is waited for before it is skipped: `moq export`'s default.
const MAX_DELAY: Duration = Duration::from_millis(500);
/// How long a viewer keeps media it has read. A session keeps 30 s by default,
/// which is about 20 MB a viewer; nothing here reads it twice.
const CACHE: Duration = Duration::from_secs(2);

/// What dials the relay for viewers that share a UDP socket and a token.
/// `fingerprint` is the relay's certificate, when it is to be trusted by that, and
/// `root` a PEM file of the only authority to trust.
pub fn client(
    bind: Option<SocketAddr>,
    token: Option<&str>,
    fingerprint: Option<String>,
    root: Option<OsString>,
) -> anyhow::Result<moq_tokio::Client> {
    let mut config = moq_tokio::connect::Config::default();
    config.bind = bind;
    // QUIC only: a viewer that fell back to WebSocket would measure another path.
    config.websocket.enabled = Some(false);
    config.tls.fingerprint = fingerprint.into_iter().collect();
    config.tls.root = root.into_iter().map(Into::into).collect();
    if let Some(token) = token {
        config.tokens = vec![token.to_string().try_into()?];
    }
    Ok(config.init(Default::default())?.with_reconnect(false))
}

/// One viewer's session. Calls `video` with the capture time, in Unix milliseconds,
/// and the size of each frame as it arrives, and `sound` with each audio frame's
/// size. With `patience`, that long without a picture once it has joined is a failure.
/// Returns only with the reason it stopped receiving.
pub async fn watch(
    client: &moq_tokio::Client,
    url: &Url,
    broadcast: &str,
    patience: Option<Duration>,
    mut video: impl FnMut(f64, usize),
    mut sound: impl FnMut(usize),
) -> anyhow::Result<()> {
    let mut cache = moq_net::origin::Config::default();
    cache.pool = moq_net::cache::Pool::new(moq_net::cache::Config::default().with_expiry(CACHE));
    let origin = moq_tokio::origin::spawn_config(cache);
    let connection = client
        .clone()
        .with_subscriber(origin.clone())
        .connect(url.clone());

    let (broadcast, picture, audio, clock) = tokio::time::timeout(JOIN_TIMEOUT, async {
        let _ = connection.clone().await.context("failed to connect")?;
        let broadcast = origin
            .consume()
            .follow(broadcast, None)?
            .available()
            .await
            .context("broadcast not found")?
            .context("broadcast went offline")?;
        let mut catalogs = hang::Catalog::<()>::subscribe(&broadcast)
            .await
            .context("no catalog")?;
        // The first catalogs of a new broadcast can be missing renditions or the clock.
        loop {
            let catalog = catalogs.next().await?.context("the catalog ended")?.value;
            // A ladder's catalog also names what its source publishes, as the source's.
            let mut videos = catalog.video.renditions.iter();
            let video = videos.find(|(_, config)| config.broadcast.is_none());
            let (Some((video, config)), Some(clock)) = (video, catalog.sync.clock) else {
                continue;
            };
            anyhow::ensure!(
                config.container == Container::Legacy,
                "only the legacy container is read"
            );
            let mut sounds = catalog.audio.renditions.iter();
            let audio = sounds
                .find(|(_, config)| config.broadcast.is_none())
                .map(|(track, _)| track.clone());
            return Ok((broadcast, video.clone(), audio, clock));
        }
    })
    .await
    .context("timed out joining")??;

    let (seen, mut pictures) = tokio::sync::watch::channel(());
    let video = read(&broadcast, &picture, |frame| {
        seen.send_replace(());
        video(capture_ms(&clock, &frame)?, frame.payload.len());
        Ok(())
    });
    // A viewer takes the sound too; only its failure is reported.
    let audio = async {
        let Some(track) = &audio else {
            return std::future::pending().await;
        };
        let frame = |frame: hang::container::Frame| {
            sound(frame.payload.len());
            Ok(())
        };
        read(&broadcast, track, frame).await.context("audio")
    };
    let stalled = async {
        let Some(patience) = patience else {
            return std::future::pending().await;
        };
        while tokio::time::timeout(patience, pictures.changed())
            .await
            .is_ok()
        {}
        patience
    };
    tokio::select! {
        ended = video => ended.context("video"),
        ended = audio => ended,
        patience = stalled => anyhow::bail!("no picture for {patience:?}"),
    }
}

/// Follows a track at the live edge, calling `frame` with each frame as it
/// arrives. A group the relay gives up on is passed over, as a player does.
async fn read(
    broadcast: &moq_net::broadcast::Consumer,
    name: &str,
    mut frame: impl FnMut(hang::container::Frame) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let live = track::Start::Live {
        min: Some(Duration::ZERO),
        max: Some(MAX_DELAY),
    };
    let subscription = track::Subscription::default().with_ranges([track::Range::from(live)]);
    let mut track = broadcast
        .track(name)?
        .subscribe(subscription)
        .await?
        .ordered();
    while let Some(item) = track.next_item().await? {
        let track::Item::Group(mut group) = item else {
            continue;
        };
        // A group that fails part-way ends alone; the gap it leaves shows in the
        // capture times of the next one.
        while let Ok(Some(next)) = group.read_frame().await {
            let decoded = hang::container::Frame::decode(next.payload)?;
            // The importer ends a group with a bare timestamp.
            if !decoded.payload.is_empty() {
                frame(decoded)?;
            }
        }
    }
    anyhow::bail!("the track ended")
}

/// When a frame was captured, in Unix milliseconds, by the catalog's clock.
fn capture_ms(clock: &Clock, frame: &hang::container::Frame) -> anyhow::Result<f64> {
    let since_epoch = clock.wall().as_micros()? as f64 + frame.timestamp.as_micros()? as f64;
    // The moq epoch, 2020-01-01T00:00:00Z.
    Ok(1_577_836_800_000.0 + since_epoch / 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_a_frame_by_the_catalog_clock() {
        // PTS zero was 1000 s after the moq epoch; the frame is 2.5 s after that.
        let micro = moq_net::Timescale::MICRO;
        let clock = Clock::new(moq_net::Timestamp::new(1_000_000_000, micro).unwrap()).unwrap();
        let frame = hang::container::Frame {
            timestamp: moq_net::Timestamp::new(2_500_000, micro).unwrap(),
            payload: Default::default(),
        };
        assert_eq!(capture_ms(&clock, &frame).unwrap(), 1_577_837_802_500.0);
    }
}
