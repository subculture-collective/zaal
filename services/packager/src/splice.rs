//! Joins the exports of one rung, end to end, into the one file its copy reads.
//!
//! An export ends when the transcoder it reads fails, although the standby carries
//! the same groups on under the same name (services/transcode/README.md,
//! "Standby"). Were the copy to end too, MediaMTX would number a new playlist from
//! the start, and no player gets over that in time.

use tokio::io::{AsyncRead, AsyncReadExt};

use crate::mp4;

/// The longest hole in a rung's timestamps that is filled in, in seconds. A
/// standby leaves about one; more means that something else publishes by now.
const LONGEST_HOLE: u64 = 5;

/// Larger than any box of a fragment that holds one frame.
const LARGEST_BOX: usize = 64 << 20;

/// Reads the next piece of a fragmented MP4 that means something alone: its
/// header, up to the `moov`, or one fragment, up to the `mdat`. Nothing once the
/// file has ended, even in the middle of a piece.
pub async fn piece(file: &mut (impl AsyncRead + Unpin)) -> Option<Vec<u8>> {
    let mut piece = Vec::new();
    loop {
        let at = piece.len();
        piece.resize(at + 8, 0);
        file.read_exact(&mut piece[at..]).await.ok()?;
        let size = u32::from_be_bytes(piece[at..at + 4].try_into().ok()?) as usize;
        if !(8..=LARGEST_BOX).contains(&size) {
            return None;
        }
        let last = matches!(&piece[at + 4..], b"moov" | b"mdat");
        piece.resize(at + size, 0);
        file.read_exact(&mut piece[at + 8..]).await.ok()?;
        if last {
            return Some(piece);
        }
    }
}

/// What the copy has been given so far.
#[derive(Default)]
pub struct Splice {
    header: Vec<u8>,
    timescale: u64,
    /// The decode time of the newest fragment.
    newest: u64,
    /// Whether an export ended and the next has not taken over yet.
    broken: bool,
}

impl Splice {
    /// The next pieces come from another export, which starts the file if none did.
    pub fn interrupt(&mut self) {
        self.broken = !self.header.is_empty();
    }

    /// Whether the copy gets this piece. Another export goes on at the first
    /// keyframe the copy does not have yet: the rest of a group cannot follow
    /// another encoder's start of it. Fails if it cannot go on in the same file.
    pub fn takes(&mut self, piece: &[u8]) -> Result<bool, &'static str> {
        if let Some(timescale) = mp4::timescale(piece) {
            if self.header.is_empty() {
                self.header = piece.to_vec();
                self.timescale = timescale.into();
                return Ok(true);
            }
            return match self.header == piece {
                true => Ok(false),
                false => Err("the rung is encoded differently now"),
            };
        }
        let Some(start) = mp4::start_time(piece) else {
            return Ok(!self.broken);
        };
        if self.broken {
            if start <= self.newest || !mp4::starts_with_keyframe(piece) {
                return Ok(false);
            }
            if start - self.newest > LONGEST_HOLE * self.timescale {
                return Err("the rung's timestamps jumped");
            }
            self.broken = false;
        }
        self.newest = start;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mp4::tests::{fragment, init, keyframe};

    const SECOND: u64 = 30_000;

    /// A splice that was given a header and a second of video, then interrupted.
    fn interrupted() -> Splice {
        let mut splice = Splice::default();
        assert_eq!(splice.takes(&init(30_000)), Ok(true));
        assert_eq!(splice.takes(&keyframe(9 * SECOND)), Ok(true));
        assert_eq!(
            splice.takes(&fragment(9 * SECOND + 1_000, &[(1_000, 0, b"p")])),
            Ok(true)
        );
        splice.interrupt();
        splice
    }

    #[tokio::test]
    async fn reads_whole_pieces() {
        let fragments = [keyframe(0), fragment(1_000, &[(1_000, 0, b"p")])];
        let file = [init(30_000), fragments.concat()].concat();
        let mut whole = file.as_slice();
        assert_eq!(piece(&mut whole).await, Some(init(30_000)));
        assert_eq!(piece(&mut whole).await.as_ref(), Some(&fragments[0]));
        assert_eq!(piece(&mut whole).await.as_ref(), Some(&fragments[1]));
        assert_eq!(piece(&mut whole).await, None);
        // The transcoder may have failed halfway through a frame.
        let mut cut = &file[init(30_000).len()..file.len() - 1];
        assert_eq!(piece(&mut cut).await.as_ref(), Some(&fragments[0]));
        assert_eq!(piece(&mut cut).await, None);
        // Sizes that no fragment has.
        assert_eq!(piece(&mut b"\0\0\0\0mdat".as_slice()).await, None);
        assert_eq!(piece(&mut b"\xff\xff\xff\xffmdat".as_slice()).await, None);
    }

    #[test]
    fn goes_on_at_the_next_new_keyframe() {
        let mut splice = interrupted();
        assert_eq!(splice.takes(&init(30_000)), Ok(false));
        // The group that was interrupted, again and from its start.
        assert_eq!(splice.takes(&keyframe(9 * SECOND)), Ok(false));
        let rest = fragment(9 * SECOND + 2_000, &[(1_000, 0, b"p")]);
        assert_eq!(splice.takes(&rest), Ok(false));
        assert_eq!(splice.takes(&keyframe(10 * SECOND)), Ok(true));
        let next = fragment(10 * SECOND + 1_000, &[(1_000, 0, b"p")]);
        assert_eq!(splice.takes(&next), Ok(true));
    }

    #[test]
    fn does_not_go_on_with_another_encoding_or_stream() {
        assert!(interrupted().takes(&init(90_000)).is_err());
        assert!(interrupted().takes(&keyframe(60 * SECOND)).is_err());
        // One that starts over never catches up; the pipeline's deadline ends it.
        assert_eq!(interrupted().takes(&keyframe(0)), Ok(false));
    }
}
