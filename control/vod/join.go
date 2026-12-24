package vod

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"math"
	"slices"
)

// Joining a recording's tracks, each stored as single-track CMAF segments, into one fragmented
// MP4 file. The segments keep their size, so the file's length and every segment's place in it
// follow from the indexes alone, and any part of it can be made without the parts before.

// joinTrack is one rendition as a track of the file.
type joinTrack struct {
	rendition string
	// init is its initialization segment.
	init     []byte
	segments []Segment
	// timed is whether its samples say how long they last, so that they can be made longer.
	timed bool
}

func (t joinTrack) timescale() int64 { return t.segments[0].Timescale }

func (t joinTrack) start() int64 { return t.segments[0].Start }

// joinPart is one segment, by its number in its track, at its place in the file.
type joinPart struct {
	at, size       int64
	track, segment int
}

// joined is the layout of the file: its head, and after that the segments.
type joined struct {
	head   []byte
	tracks []joinTrack
	parts  []joinPart
	size   int64
	// lead is how much later than the sound the picture starts, in its timescale. The first
	// picture stays that much longer instead, since YouTube asks for files without edit lists
	// (#897).
	lead int64
}

// join lays out a file of video and, unless it has no segments, audio.
func join(video, audio joinTrack) *joined {
	file := &joined{tracks: []joinTrack{video}}
	if len(audio.segments) > 0 {
		file.tracks = append(file.tracks, audio)
	}
	if first := earliest(file.tracks); video.timed {
		file.lead = video.start() - first.start()*video.timescale()/first.timescale()
	}
	// Each video segment is followed by the sound up to the next one. The index in the file's
	// head (sidx) has an entry for each such stretch, for players to seek by.
	entries := make([]byte, 0, 12*len(video.segments))
	next := 0
	for i, s := range video.segments {
		start := file.size
		file.add(0, i)
		last := i == len(video.segments)-1
		length := s.Duration
		if !last {
			length = video.segments[i+1].Start - s.Start
		}
		if i == 0 {
			length += file.lead
		}
		for ; next < len(audio.segments); next++ {
			a := audio.segments[next]
			if !last && a.Start*s.Timescale >= video.segments[i+1].Start*a.Timescale {
				break
			}
			file.add(1, next)
		}
		entries = binary.BigEndian.AppendUint32(entries, uint32(file.size-start))
		entries = binary.BigEndian.AppendUint32(entries, uint32(min(length, math.MaxUint32)))
		// Starts with a sync sample (SAP type 1).
		entries = binary.BigEndian.AppendUint32(entries, 0x9000_0000)
	}

	file.head = append(joinInit(file.tracks, file.lead), joinIndex(file.tracks[0], entries)...)
	for i := range file.parts {
		file.parts[i].at += int64(len(file.head))
	}
	file.size += int64(len(file.head))
	return file
}

func (f *joined) add(track, segment int) {
	size := f.tracks[track].segments[segment].Bytes
	f.parts = append(f.parts, joinPart{at: f.size, size: size, track: track, segment: segment})
	f.size += size
}

// earliest is the track that starts first.
func earliest(tracks []joinTrack) joinTrack {
	return slices.MinFunc(tracks, func(a, b joinTrack) int {
		return cmp.Compare(a.start()*b.timescale(), b.start()*a.timescale())
	})
}

// joinInit is the start of the file: ftyp, and a moov with every track.
func joinInit(tracks []joinTrack, lead int64) []byte {
	first := earliest(tracks)
	// ms is a time in t's timescale from the start of the file, in the movie's timescale.
	ms := func(t joinTrack, at int64) int64 {
		return at*1000/t.timescale() - first.start()*1000/first.timescale()
	}
	// Version 0, a timescale of 1000 and no duration: mehd has that of the fragments.
	mvhd := make([]byte, 100)
	binary.BigEndian.PutUint32(mvhd[12:], 1000)
	binary.BigEndian.PutUint32(mvhd[20:], 0x1_0000) // rate
	binary.BigEndian.PutUint16(mvhd[24:], 0x100)    // volume
	for i, v := range []uint32{0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000} {
		binary.BigEndian.PutUint32(mvhd[36+4*i:], v)
	}
	binary.BigEndian.PutUint32(mvhd[96:], uint32(len(tracks)+1)) // next track
	var end int64
	for _, t := range tracks {
		last := t.segments[len(t.segments)-1]
		end = max(end, ms(t, last.Start+last.Duration))
	}
	mehd := binary.BigEndian.AppendUint64([]byte{1, 0, 0, 0}, uint64(end))

	moov := box("mvhd", mvhd)
	mvex := box("mehd", mehd)
	for i, t := range tracks {
		id := uint32(i + 1)
		var trak []byte
		for rest := descend(t.init, "moov", "trak"); len(rest) > 0; {
			kind, body, ok := nextBox(rest)
			if !ok {
				break
			}
			rest = rest[8+len(body):]
			switch kind {
			case "tkhd":
				setTrack(body, id)
				trak = append(trak, box(kind, body)...)
				if late := ms(t, t.start()); late > 0 && (i > 0 || lead == 0) {
					trak = append(trak, delay(late)...)
				}
			case "edts":
			default:
				trak = append(trak, box(kind, body)...)
			}
		}
		moov = append(moov, box("trak", trak)...)
		trex := make([]byte, 24)
		trex[11] = 1 // the first sample description
		if own := descend(t.init, "moov", "mvex", "trex"); len(own) == len(trex) {
			copy(trex, own)
		}
		binary.BigEndian.PutUint32(trex[4:], id)
		mvex = append(mvex, box("trex", trex)...)
	}
	return append(box("ftyp", []byte("isom\x00\x00\x02\x00isomiso6mp41")), box("moov", moov, box("mvex", mvex))...)
}

// setTrack gives a tkhd its track's ID, and no duration of its own.
func setTrack(tkhd []byte, id uint32) {
	switch {
	case len(tkhd) >= 36 && tkhd[0] == 1:
		binary.BigEndian.PutUint32(tkhd[20:], id)
		clear(tkhd[28:36])
	case len(tkhd) >= 24:
		binary.BigEndian.PutUint32(tkhd[12:], id)
		clear(tkhd[20:24])
	}
}

// delay is the edit list of a track that begins ms into the file. Its samples count from zero,
// because Apple's players take the first of a track to be at zero whatever its fragment says.
func delay(ms int64) []byte {
	elst := []byte{1, 0, 0, 0, 0, 0, 0, 2} // version 1, two edits
	// Nothing for ms, and then the samples to the end of the fragments, which has no duration.
	for _, edit := range [][2]int64{{ms, -1}, {0, 0}} {
		elst = binary.BigEndian.AppendUint64(elst, uint64(edit[0]))
		elst = binary.BigEndian.AppendUint64(elst, uint64(edit[1]))
		elst = binary.BigEndian.AppendUint32(elst, 0x1_0000) // at normal speed
	}
	return box("edts", box("elst", elst))
}

// joinIndex is the file's sidx. Its entry count has 16 bits: a recording of more segments, three
// days of them, goes without.
func joinIndex(video joinTrack, entries []byte) []byte {
	if len(entries)/12 > math.MaxUint16 {
		return nil
	}
	body := []byte{1, 0, 0, 0, 0, 0, 0, 1} // version 1, track 1
	body = binary.BigEndian.AppendUint32(body, uint32(video.timescale()))
	// From time zero, and the first entry follows at once.
	body = append(body, make([]byte, 16)...)
	body = binary.BigEndian.AppendUint32(body, uint32(len(entries)/12))
	return box("sidx", body, entries)
}

var errSegment = errors.New("not a segment as the recorder writes it")

// place turns the segment of part number n into the bytes the file has there: its fragments as a
// single one, with its track's ID and times from the track's start, padded to the same size.
// Apple's players stop at a fragment that is not numbered one more than the last, and how many
// fragments the segments before this one hold is not known here; how many segments is.
func (f *joined) place(data []byte, n int) ([]byte, error) {
	t := f.tracks[f.parts[n].track]
	defaults := readDefaults(t.init)
	var tfhd, tfdt, samples []byte
	var runs [][]byte
	// end is where the fragments so far end, on the track's own timeline.
	var end int64
	for rest := data; len(rest) > 0; {
		kind, moof, ok := nextBox(rest)
		if !ok || kind != "moof" {
			return nil, errSegment
		}
		rest = rest[8+len(moof):]
		kind, mdat, ok := nextBox(rest)
		if !ok || kind != "mdat" {
			return nil, errSegment
		}
		rest = rest[8+len(mdat):]
		at, ok := readMoof(moof, defaults)
		traf := child(moof, "traf")
		head := child(traf, "tfhd")
		// A base data offset (flag 1) says where in its own file its samples are.
		if !ok || len(head) < 8 || head[3]&1 != 0 {
			return nil, errSegment
		}
		if tfhd == nil {
			tfhd, tfdt = head, child(traf, "tfdt")
		} else if !bytes.Equal(tfhd, head) {
			return nil, errSegment
		} else if at.start != end {
			// Where a piece is missing, the last sample before it lasts until the next.
			stretch(runs[len(runs)-1], at.start-end)
		}
		end = at.start + at.duration
		for len(traf) > 0 {
			kind, body, _ := nextBox(traf)
			traf = traf[8+len(body):]
			if kind != "trun" {
				continue
			}
			if body[3]&1 != 0 {
				// From the start of its moof to its place among the samples of all of them.
				offset := binary.BigEndian.Uint32(body[8:]) - uint32(8+len(moof)+8) + uint32(len(samples))
				binary.BigEndian.PutUint32(body[8:], offset)
			}
			runs = append(runs, body)
		}
		samples = append(samples, mdat...)
	}
	if tfhd == nil {
		return nil, errSegment
	}
	// The same up to the next segment: for players that only add up what the samples last.
	number := f.parts[n].segment
	if number+1 < len(t.segments) {
		stretch(runs[len(runs)-1], t.segments[number+1].Start-end)
	}
	// Times from the track's start.
	start := t.start()
	if f.parts[n].track == 0 && number > 0 {
		start -= f.lead
	} else if f.parts[n].track == 0 {
		lengthen(runs[0], 0, f.lead)
	}
	binary.BigEndian.PutUint32(tfhd[4:], uint32(f.parts[n].track+1))
	if tfdt[0] == 1 {
		binary.BigEndian.PutUint64(tfdt[4:], binary.BigEndian.Uint64(tfdt[4:])-uint64(start))
	} else {
		binary.BigEndian.PutUint32(tfdt[4:], binary.BigEndian.Uint32(tfdt[4:])-uint32(start))
	}
	size := 8 + 16 + 8 + 8 + len(tfhd) + 8 + len(tfdt)
	for _, run := range runs {
		size += 8 + len(run)
	}
	traf := slices.Concat(box("tfhd", tfhd), box("tfdt", tfdt))
	for _, run := range runs {
		if run[3]&1 != 0 {
			binary.BigEndian.PutUint32(run[8:], binary.BigEndian.Uint32(run[8:])+uint32(size+8))
		}
		traf = append(traf, box("trun", run)...)
	}
	mfhd := binary.BigEndian.AppendUint32([]byte{0, 0, 0, 0}, uint32(n+1))
	placed := slices.Concat(box("moof", box("mfhd", mfhd), box("traf", traf)), box("mdat", samples))
	switch spare := len(data) - len(placed); {
	case spare == 0:
	case spare >= 8:
		placed = append(placed, box("free", make([]byte, spare-8))...)
	default:
		return nil, errSegment
	}
	return placed, nil
}

// stretch adds to the duration of a trun's last sample, where the trun gives durations.
func stretch(run []byte, by int64) {
	lengthen(run, int(binary.BigEndian.Uint32(run[4:]))-1, by)
}

// lengthen adds to the duration of a trun's sample number n, from 0.
func lengthen(run []byte, n int, by int64) {
	flags := binary.BigEndian.Uint32(run) & 0xffffff
	if flags&0x100 == 0 {
		return
	}
	// The data offset and the first sample's flags are optional, and each sample has a 32-bit
	// field for each of the other flags that is set, the duration first.
	at, fields := 8, 0
	for _, flag := range []uint32{1, 4} {
		if flags&flag != 0 {
			at += 4
		}
	}
	for _, flag := range []uint32{0x100, 0x200, 0x400, 0x800} {
		if flags&flag != 0 {
			fields++
		}
	}
	sample := run[at+4*fields*n:]
	binary.BigEndian.PutUint32(sample, uint32(max(0, int64(binary.BigEndian.Uint32(sample))+by)))
}

var sampleEntry = []string{"moov", "trak", "mdia", "minf", "stbl", "stsd"}

// sameDecoder reports whether what follows the initialization segment b plays after a: they
// describe the same decoder, or one that reads its parameters from the samples.
func sameDecoder(a, b []byte) bool {
	x, y := descend(a, sampleEntry...), descend(b, sampleEntry...)
	if bytes.Equal(x, y) {
		return true
	}
	if len(x) < 16 || len(y) < 16 {
		return false
	}
	kind := string(x[12:16])
	return kind == string(y[12:16]) && slices.Contains([]string{"avc3", "hev1", "av01"}, kind)
}

// avc1 returns an H.264 track's initialization segment with the parameter sets that its first
// segment carries. The recorder leaves them in the samples (avc3), which many players and
// editors do not open as a file.
func avc1(init, segment []byte) []byte {
	return rewrite(init, func(stsd []byte) []byte {
		if len(stsd) < 8 {
			return stsd
		}
		kind, entry, ok := nextBox(stsd[8:])
		if !ok || kind != "avc3" || len(entry) < 78 {
			return stsd
		}
		old := child(entry[78:], "avcC")
		if len(old) < 7 || old[5]&31 != 0 || old[6] != 0 {
			return stsd
		}
		sps, pps := parameterSets(child(segment, "mdat"), int(old[4]&3)+1)
		if len(sps) == 0 || len(sps[0]) < 4 || len(pps) == 0 {
			return stsd
		}
		config := append([]byte{1}, sps[0][1:4]...)
		config = append(config, old[4], 0xe0|byte(len(sps)))
		for _, set := range sps {
			config = append(binary.BigEndian.AppendUint16(config, uint16(len(set))), set...)
		}
		config = append(config, byte(len(pps)))
		for _, set := range pps {
			config = append(binary.BigEndian.AppendUint16(config, uint16(len(set))), set...)
		}
		// What follows the sets says the chroma format and bit depths.
		config = append(config, old[7:]...)
		boxes := rewrite(entry[78:], func([]byte) []byte { return config }, "avcC")
		return append(slices.Clone(stsd[:8]), box("avc1", entry[:78], boxes)...)
	}, sampleEntry...)
}

// parameterSets returns the H.264 parameter sets before the first picture in samples, whose NAL
// units each follow their length in lengthSize bytes.
func parameterSets(samples []byte, lengthSize int) (sps, pps [][]byte) {
	for len(samples) > lengthSize {
		size := 0
		for _, b := range samples[:lengthSize] {
			size = size<<8 | int(b)
		}
		samples = samples[lengthSize:]
		if size < 1 || size > len(samples) {
			break
		}
		unit := samples[:size]
		samples = samples[size:]
		switch unit[0] & 31 {
		case 1, 5: // a picture
			return sps, pps
		case 7:
			sps = append(sps, unit)
		case 8:
			pps = append(pps, unit)
		}
	}
	return sps, pps
}
