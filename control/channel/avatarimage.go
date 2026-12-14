package channel

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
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
	if len(data) == 0 {
		return avatarImage{}, &httpError{http.StatusBadRequest, "image: choose an image file"}
	}
	if len(data) > MaxAvatarBytes {
		return avatarImage{}, tooLarge()
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || !avatarFormats[format] {
		return avatarImage{}, &httpError{http.StatusUnsupportedMediaType, "image: need a JPEG, PNG or WebP image"}
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxSourceSide || cfg.Height > maxSourceSide {
		return avatarImage{}, badRequest("image: at most %d by %d pixels; this is %d by %d", maxSourceSide, maxSourceSide, cfg.Width, cfg.Height)
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return avatarImage{}, badRequest("image: this file could not be read as an image (an animated WebP cannot be; use a still one)")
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
	sum := sha256.Sum256(buf.Bytes())
	return avatarImage{
		data:        buf.Bytes(),
		file:        hex.EncodeToString(sum[:8]) + "." + ext,
		contentType: avatarTypes[ext],
	}, nil
}

func tooLarge() error {
	return &httpError{http.StatusRequestEntityTooLarge, fmt.Sprintf("image: at most %d MB", MaxAvatarBytes>>20)}
}
