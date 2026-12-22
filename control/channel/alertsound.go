// What an alert sound may be: an MP3, or an Ogg file with one Vorbis or Opus stream, at most
// MaxAlertSoundSeconds long. The length is read here, from the frames or pages themselves,
// rather than from a field a file states about itself.
package channel

import (
	"bytes"
	"encoding/binary"
	"net/http"
)

func checkAlertSound(data []byte) (string, error) {
	ext, seconds, ok := "ogg", 0.0, false
	if bytes.HasPrefix(data, []byte("OggS")) {
		seconds, ok = oggSeconds(data)
	} else {
		ext = "mp3"
		seconds, ok = mp3Seconds(data)
	}
	if !ok {
		return "", &httpError{http.StatusUnsupportedMediaType, "sound: need an MP3, or an Ogg Vorbis or Opus file"}
	}
	if seconds > MaxAlertSoundSeconds+soundSlack {
		return "", badRequest("sound: at most %d seconds; this is %.1f", MaxAlertSoundSeconds, seconds)
	}
	return ext, nil
}

// mp3Seconds adds up the MPEG layer III frames after any ID3 tags. The file must be mostly
// frames, and start with them.
func mp3Seconds(data []byte) (float64, bool) {
	for len(data) >= 10 && string(data[:3]) == "ID3" {
		// The tag's size is four bytes of seven bits each, without its header and footer.
		size := 10 + (int(data[6]&0x7f)<<21 | int(data[7]&0x7f)<<14 | int(data[8]&0x7f)<<7 | int(data[9]&0x7f))
		if data[5]&0x10 != 0 {
			size += 10
		}
		if size > len(data) {
			return 0, false
		}
		data = data[size:]
	}
	if n := len(data); n >= 128 && string(data[n-128:n-125]) == "TAG" {
		data = data[:n-128]
	}
	var seconds float64
	frames, framed, first := 0, 0, -1
	synced := false
	for i := 0; i+4 <= len(data); {
		length, long, ok := mp3Frame(data[i:])
		// Out of step, a header counts only when another follows where it says, so stray bytes
		// that look like one are passed over.
		if ok && !synced && i+length != len(data) {
			_, _, ok = mp3Frame(data[min(i+length, len(data)):])
		}
		if !ok {
			synced = false
			i++
			continue
		}
		if first < 0 {
			first = i
		}
		seconds += long
		frames++
		framed += min(length, len(data)-i)
		synced = true
		i += length
	}
	return seconds, frames >= 2 && first < 4096 && framed >= len(data)/2
}

// Layer III's bit rates in kbit/s, by the header's index from 1, and the sample rates of MPEG 1.
// MPEG 2 halves those, and MPEG 2.5 quarters them.
var (
	mp3Rates1     = [...]int{32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320}
	mp3Rates2     = [...]int{8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160}
	mp3SampleRate = [...]int{44100, 48000, 32000}
)

// mp3Frame reads the frame header at the start of b: the frame's length in bytes and in seconds.
func mp3Frame(b []byte) (int, float64, bool) {
	if len(b) < 4 || b[0] != 0xff || b[1]&0xe0 != 0xe0 {
		return 0, 0, false
	}
	version, layer := b[1]>>3&3, b[1]>>1&3
	rate, sample := int(b[2]>>4), int(b[2]>>2&3)
	// Version 1 is reserved; layer 1 means III. Rate 0 is "free", which no encoder writes.
	if version == 1 || layer != 1 || rate == 0 || rate == 15 || sample == 3 {
		return 0, 0, false
	}
	samples, kbits, hz := 1152, mp3Rates1[rate-1], mp3SampleRate[sample]
	if version != 3 {
		samples, kbits, hz = 576, mp3Rates2[rate-1], hz/2
		if version == 0 {
			hz /= 2
		}
	}
	length := samples/8*kbits*1000/hz + int(b[2]>>1&1)
	return length, float64(samples) / float64(hz), true
}

// oggSeconds walks the pages of a file holding one stream and takes the last page's position in
// it, in samples.
func oggSeconds(data []byte) (float64, bool) {
	var serial uint32
	var rate, skip, last int64
	for first := true; len(data) > 0; first = false {
		if len(data) < 27 || string(data[:4]) != "OggS" || data[4] != 0 || len(data) < 27+int(data[26]) {
			return 0, false
		}
		header := 27 + int(data[26])
		size := header
		for _, n := range data[27:header] {
			size += int(n)
		}
		if size > len(data) {
			return 0, false
		}
		starts := data[5]&0x02 != 0
		if first {
			serial = binary.LittleEndian.Uint32(data[14:])
			packet := data[header:size]
			switch {
			case len(packet) >= 16 && string(packet[:7]) == "\x01vorbis":
				rate = int64(binary.LittleEndian.Uint32(packet[12:]))
			case len(packet) >= 19 && string(packet[:8]) == "OpusHead":
				// Opus counts at 48 kHz whatever was encoded, and its first samples are not played.
				rate, skip = 48000, int64(binary.LittleEndian.Uint16(packet[10:]))
			}
			if rate == 0 || !starts {
				return 0, false
			}
		} else if starts || binary.LittleEndian.Uint32(data[14:]) != serial {
			// A second stream, such as video, or a chain of files.
			return 0, false
		}
		// -1 marks a page on which no packet ends.
		if position := int64(binary.LittleEndian.Uint64(data[6:])); position > last {
			last = position
		}
		data = data[size:]
	}
	if last <= skip {
		return 0, false
	}
	return float64(last-skip) / float64(rate), true
}
