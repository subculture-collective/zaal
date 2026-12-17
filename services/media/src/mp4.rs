//! Walk ordinary MP4 boxes in a buffered fragment.

use std::ops::Range;

/// The boxes laid end to end in `range` of `data`: type and body range.
/// Stops at malformed, zero-size or extended-size headers.
pub fn boxes(data: &[u8], range: Range<usize>) -> impl Iterator<Item = ([u8; 4], Range<usize>)> {
    let limit = range.end.min(data.len());
    let mut at = range.start;
    std::iter::from_fn(move || {
        let header = data.get(at..limit)?.first_chunk::<8>()?;
        let size = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
        let kind = header[4..].try_into().ok()?;
        if size < 8 || at.checked_add(size)? > limit {
            return None;
        }
        let body = at + 8..at + size;
        at += size;
        Some((kind, body))
    })
}

/// The bodies of every box at `path`, outermost first.
pub fn find(data: &[u8], path: &[&[u8; 4]]) -> Vec<Range<usize>> {
    let whole = 0..data.len();
    let mut found = vec![whole];
    for want in path {
        found = found
            .into_iter()
            .flat_map(|range| boxes(data, range))
            .filter(|(kind, _)| kind == *want)
            .map(|(_, body)| body)
            .collect();
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_bodies_keep_absolute_offsets_and_order() {
        let data = b"\0\0\0\x19moof\0\0\0\x09trafx\0\0\0\x08traf";
        assert_eq!(find(data, &[b"moof", b"traf"]), vec![16..17, 25..25]);
    }

    #[test]
    fn stops_at_invalid_or_extended_sizes_without_skipping_ahead() {
        for size in [0u32, 1, 7, u32::MAX] {
            let mut data = b"\0\0\0\x08free".to_vec();
            data.extend(size.to_be_bytes());
            data.extend(b"mdat\0\0\0\0\0\0\0\x10\0\0\0\x08free");
            assert_eq!(
                boxes(&data, 0..data.len()).collect::<Vec<_>>(),
                vec![(*b"free", 8..8)]
            );
        }
    }

    #[test]
    fn respects_parent_and_buffer_bounds() {
        let data = b"\0\0\0\x09mdatx";
        assert!(boxes(data, 0..8).next().is_none());
        assert!(boxes(&data[..8], 0..usize::MAX).next().is_none());
        assert!(boxes(&data[..7], 0..7).next().is_none());
        assert!(boxes(data, usize::MAX..usize::MAX).next().is_none());
    }
}
