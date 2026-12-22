package channel

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"image"
	"image/color"
	"image/jpeg" // also registers the JPEG decoder for image.DecodeConfig and image.Decode
	"image/png"  // and PNG
	"net/http"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp" // and WebP
)

// Limits on an avatar.
const (
	// MaxAvatarBytes is the largest file taken.
	MaxAvatarBytes = 2 << 20
	// MaxAvatarSide is the width and height of the stored image, or less for a small source.
	MaxAvatarSide = 300
	// maxSourceSide is the largest width or height decoded. A decoded image takes up to 4 bytes
	// a pixel, so a small file of a huge image must be refused from its header.
	maxSourceSide = 4096
	// avatarJPEGQuality is the quality an opaque avatar is saved at.
	avatarJPEGQuality = 88
)

// avatarFormats are the formats taken, by the name image.DecodeConfig reports. The decoders
// of other packages are registered in the same process, so the name has to be checked.
var avatarFormats = map[string]bool{"jpeg": true, "png": true, "webp": true}

// avatarTypes are the media types of the stored files, by extension.
var avatarTypes = map[string]string{"jpg": "image/jpeg", "png": "image/png"}

// avatarImage is a finished avatar: a square image of at most MaxAvatarSide pixels.
type avatarImage struct {
	data []byte
	// file is the object's name: the first 16 hex digits of its SHA-256 and the extension.
	file        string
	contentType string
}

// makeAvatar decides from the bytes alone whether data is an image an avatar may be made of,
// and makes it: the largest centred square of the image, scaled down to at most MaxAvatarSide
// pixels (a smaller one is not scaled up). An image with transparency is saved as PNG, which
// keeps it; any other as JPEG, which is much smaller for a photo. Go cannot write WebP. Of an
// animated PNG, only the first frame is read. An animated WebP, which Go cannot read, is refused.
// Metadata such as EXIF is dropped with the rest of the file.
func makeAvatar(data []byte) (avatarImage, error) {
	src, err := readPicture(data, 1)
	if err != nil {
		return avatarImage{}, err
	}

	b := src.Bounds()
	side := min(b.Dx(), b.Dy())
	x, y := b.Min.X+(b.Dx()-side)/2, b.Min.Y+(b.Dy()-side)/2
	square := image.Rect(x, y, x+side, y+side)
	out := min(side, MaxAvatarSide)
	dst := image.NewRGBA(image.Rect(0, 0, out, out))
	if out == side {
		xdraw.Copy(dst, image.Point{}, src, square, xdraw.Src, nil)
	} else {
		xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, square, xdraw.Src, nil)
	}

	var buf bytes.Buffer
	ext := "png"
	if opaque, ok := src.(interface{ Opaque() bool }); ok && opaque.Opaque() {
		ext = "jpg"
		err = jpeg.Encode(&buf, dst, &jpeg.Options{Quality: avatarJPEGQuality})
	} else {
		err = (&png.Encoder{CompressionLevel: png.BestCompression}).Encode(&buf, dst)
	}
	if err != nil {
		return avatarImage{}, fmt.Errorf("encode avatar: %w", err)
	}
	return named(buf.Bytes(), ext), nil
}

// named gives a finished image the file name its contents decide.
func named(data []byte, ext string) avatarImage {
	sum := sha256.Sum256(data)
	return avatarImage{data: data, file: hex.EncodeToString(sum[:8]) + "." + ext, contentType: avatarTypes[ext]}
}

// readPicture decodes an uploaded JPEG, PNG or WebP, turned upright, refusing one that is too
// large a file, too many pixels, or narrower than minWidth.
func readPicture(data []byte, minWidth int) (image.Image, error) {
	if len(data) == 0 {
		return nil, &httpError{http.StatusBadRequest, "image: choose an image file"}
	}
	if len(data) > MaxAvatarBytes {
		return nil, tooLarge()
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || !avatarFormats[format] {
		return nil, &httpError{http.StatusUnsupportedMediaType, "image: need a JPEG, PNG or WebP image"}
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxSourceSide || cfg.Height > maxSourceSide {
		return nil, badRequest("image: at most %d by %d pixels; this is %d by %d", maxSourceSide, maxSourceSide, cfg.Width, cfg.Height)
	}
	var orientation uint16 = 1
	if format == "jpeg" {
		orientation = jpegOrientation(data)
	}
	// The width a viewer sees: orientations 5 to 8 lie on their side.
	width := cfg.Width
	if orientation >= 5 {
		width = cfg.Height
	}
	if width < minWidth {
		return nil, badRequest("image: at least %d pixels wide; this is %d", minWidth, width)
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, badRequest("image: this file could not be read as an image (an animated WebP cannot be; use a still one)")
	}
	if orientation > 1 {
		src = orientedJPEG{src, orientation}
	}
	return src, nil
}

func tooLarge() error {
	return &httpError{http.StatusRequestEntityTooLarge, fmt.Sprintf("image: at most %d MB", MaxAvatarBytes>>20)}
}

// Walk header segments only. Missing or malformed metadata means no transform.
func jpegOrientation(data []byte) uint16 {
	if !bytes.HasPrefix(data, []byte{0xff, 0xd8}) {
		return 1
	}
	data = data[2:]
	for len(data) >= 4 && data[0] == 0xff {
		if data[1] == 0xff {
			data = data[1:]
			continue
		}
		if data[1] == 0xda || data[1] == 0xd9 {
			break
		}
		n := int(binary.BigEndian.Uint16(data[2:]))
		if n < 2 || n > len(data)-2 {
			break
		}
		segment := data[4 : 2+n]
		if data[1] == 0xe1 && bytes.HasPrefix(segment, []byte("Exif\x00\x00")) {
			return tiffOrientation(segment[6:])
		}
		data = data[2+n:]
	}
	return 1
}

// Orientation is a single inline SHORT in the first TIFF directory.
func tiffOrientation(b []byte) uint16 {
	if len(b) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(b[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return 1
	}
	offset := order.Uint32(b[4:])
	if offset < 8 || uint64(offset) > uint64(len(b)-2) {
		return 1
	}
	count := int(order.Uint16(b[offset:]))
	entries := b[offset+2:]
	if count > len(entries)/12 {
		return 1
	}
	for range count {
		if order.Uint16(entries) == 0x112 && order.Uint16(entries[2:]) == 3 && order.Uint32(entries[4:]) == 1 {
			if o := order.Uint16(entries[8:]); o >= 1 && o <= 8 {
				return o
			}
		}
		entries = entries[12:]
	}
	return 1
}

// Map upright coordinates back to the zero-origin JPEG without allocating
// another full-size image. Swapping axes preserves the source side limit.
type orientedJPEG struct {
	image.Image
	orientation uint16
}

func (j orientedJPEG) Opaque() bool { return true }

func (j orientedJPEG) Bounds() image.Rectangle {
	b := j.Image.Bounds()
	if j.orientation >= 5 {
		return image.Rect(0, 0, b.Dy(), b.Dx())
	}
	return b
}

func (j orientedJPEG) At(x, y int) color.Color {
	b := j.Image.Bounds()
	if j.orientation >= 5 {
		x, y = y, x
	}
	switch j.orientation {
	case 2, 3, 7, 8:
		x = b.Dx() - 1 - x
	}
	switch j.orientation {
	case 3, 4, 6, 7:
		y = b.Dy() - 1 - y
	}
	return j.Image.At(x, y)
}
