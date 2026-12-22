package channel

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"

	xdraw "golang.org/x/image/draw"
)

// BannerPrefix starts every banner's key in the bucket.
const BannerPrefix = "banners/"

// Limits on a banner. The upload is limited like an avatar's: MaxAvatarBytes and maxSourceSide.
const (
	// MinBannerWidth is the narrowest image taken, so the banner stays sharp across the page.
	MinBannerWidth = 1200
	// maxBannerWidth is the width of the stored image, or less for a narrower source.
	maxBannerWidth = 1920
	// maxStoredBannerBytes is the most served: a noisy image can grow when saved again.
	maxStoredBannerBytes = 16 << 20
)

// makeBanner makes a banner from an upload: the whole image, scaled down to at most
// maxBannerWidth, saved as JPEG (the page crops it to its frame). Transparency is filled with the
// dark of the video surround. Metadata such as EXIF is dropped with the rest of the file.
func makeBanner(data []byte) (avatarImage, error) {
	src, err := readPicture(data, MinBannerWidth)
	if err != nil {
		return avatarImage{}, err
	}
	b := src.Bounds()
	width := min(b.Dx(), maxBannerWidth)
	height := max(1, b.Dy()*width/b.Dx())
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	xdraw.Draw(dst, dst.Bounds(), image.NewUniform(color.RGBA{0x1e, 0x1b, 0x25, 0xff}), image.Point{}, xdraw.Src)
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, b, xdraw.Over, nil)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: avatarJPEGQuality}); err != nil {
		return avatarImage{}, fmt.Errorf("encode banner: %w", err)
	}
	return named(buf.Bytes(), "jpg"), nil
}

// bannerURL is the address of the channel's banner, or empty for none.
func bannerURL(channel, file string) string {
	if file == "" {
		return ""
	}
	return bannerPicture.url(channel, file)
}
