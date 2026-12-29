package qqbot

import (
	_ "embed"
	"image"
	"image/color"
	"image/draw"
	"math"
	"sync"
	"time"

	"golang.org/x/image/font"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
	"golang.org/x/image/vector"
)

var (
	cardInk   = color.RGBA{24, 32, 60, 255}
	cardMuted = color.RGBA{84, 98, 133, 255}
	cardBlue  = color.RGBA{65, 78, 219, 255}
	cardRule  = color.RGBA{231, 235, 246, 255}
	cardWhite = color.RGBA{255, 255, 255, 255}
)

// The small stack in the header is drawn locally so cards also work offline.
func drawCardMark(img *image.RGBA, x, y int) {
	poly := func(ink color.RGBA, points ...int) {
		var path vector.Rasterizer
		path.Reset(214, 170)
		path.MoveTo(float32(points[0]), float32(points[1]))
		for i := 2; i < len(points); i += 2 {
			path.LineTo(float32(points[i]), float32(points[i+1]))
		}
		path.ClosePath()
		path.Draw(img, image.Rect(x, y, x+214, y+170), image.NewUniform(ink), image.Point{})
	}
	for i, c := range []color.RGBA{{156, 176, 255, 255}, {105, 126, 255, 255}, {72, 76, 226, 255}} {
		cy := 104 - i*28
		poly(c, 26, cy, 105, cy-39, 184, cy, 184, cy+8, 105, cy+48, 26, cy+8)
		poly(color.RGBA{c.R + 29, c.G + 27, 255, 255}, 26, cy, 105, cy-39, 184, cy, 105, cy+40)
	}
	poly(cardWhite, 104, 29, 112, 43, 143, 48, 112, 53, 104, 67, 96, 53, 66, 48, 96, 43)
	for _, p := range [][3]int{{19, 25, 13}, {188, 121, 17}, {53, 144, 8}} {
		a, b, r := p[0], p[1], p[2]
		poly(cardBlue, a, b-r, a+r/4, b-r/4, a+r, b, a+r/4, b+r/4, a, b+r, a-r/4, b+r/4, a-r, b, a-r/4, b-r/4)
	}
}

func cardPanel(img *image.RGBA, box image.Rectangle, ink color.RGBA, radius int) {
	fill := image.NewUniform(ink)
	for y := box.Min.Y; y < box.Max.Y; y++ {
		d := max(0, float64(radius-min(y-box.Min.Y, box.Max.Y-1-y))-0.5)
		dx := radius - int(math.Round(math.Sqrt(float64(radius*radius)-d*d)))
		draw.Draw(img, image.Rect(box.Min.X+dx, y, box.Max.X-dx, y+1), fill, image.Point{}, draw.Src)
	}
}

const (
	cardWidth = 1080
	cardPad   = 36
	cardInset = 32
	cardLeft  = cardPad + cardInset
	cardRight = cardWidth - cardLeft
	cardTop   = 202
	cardGap   = 24
)

// Faces have mutable glyph caches. Each rendered message owns one set.
type cardFaces struct{ heading, emphasis, body, small font.Face }

func newCardFaces() (cardFaces, error) {
	return newCardFacesWithSizes([4]float64{54, 36, 32, 27})
}

func newCardFacesWithSizes(sizes [4]float64) (cardFaces, error) {
	f, err := cardFont()
	if err != nil {
		return cardFaces{}, err
	}
	var faces cardFaces
	for i, target := range []*font.Face{&faces.heading, &faces.emphasis, &faces.body, &faces.small} {
		*target, err = opentype.NewFace(f, &opentype.FaceOptions{Size: sizes[i], DPI: 72})
		if err != nil {
			faces.close()
			return cardFaces{}, err
		}
	}
	return faces, nil
}

func (faces cardFaces) close() {
	for _, face := range []font.Face{faces.heading, faces.emphasis, faces.body, faces.small} {
		if face != nil {
			face.Close()
		}
	}
}

func cardAccent(ink color.RGBA) (color.RGBA, color.RGBA) {
	switch ink {
	case cardGreen:
		return color.RGBA{220, 249, 239, 255}, color.RGBA{0, 122, 90, 255}
	case cardRed:
		return color.RGBA{255, 233, 238, 255}, color.RGBA{190, 39, 73, 255}
	case cardGold:
		return color.RGBA{255, 241, 214, 255}, color.RGBA{160, 91, 0, 255}
	default:
		return color.RGBA{232, 236, 255, 255}, cardBlue
	}
}

type cardCanvas struct{ *image.RGBA }

func (img cardCanvas) label(face font.Face, x, y int, ink color.RGBA, s string, bold bool) {
	d := font.Drawer{Dst: img, Src: image.NewUniform(ink), Face: face, Dot: fixed.P(x, y)}
	d.DrawString(s)
	if bold {
		d.Dot = fixed.P(x+1, y)
		d.DrawString(s)
	}
}

func newCardCanvas(height int, faces cardFaces, now time.Time, title, subtitle string) cardCanvas {
	heading, body, small := faces.heading, faces.body, faces.small
	const width = cardWidth
	img := cardCanvas{image.NewRGBA(image.Rect(0, 0, width, height))}
	// A soft blue wash fades into the neutral canvas below the header.
	for y := range height {
		t := min(1, float64(y)/380)
		c := color.RGBA{uint8(226 + 16*t), uint8(232 + 13*t), uint8(255 - 3*t), 255}
		draw.Draw(img, image.Rect(0, y, width, y+1), image.NewUniform(c), image.Point{}, draw.Src)
	}
	drawCardMark(img.RGBA, width-260, 16)
	img.label(heading, 56, 87, cardInk, cardLabel(heading, title, width-340), true)
	stamp := now.In(time.FixedZone("CST", 8*3600)).Format("01-02 15:04") + "  UTC+8"
	available := width - 350 - font.MeasureString(small, stamp).Ceil()
	x := 58
	if subtitle != "" {
		text := cardLabel(body, subtitle, available)
		img.label(body, x, 151, cardBlue, text, true)
		x += font.MeasureString(body, text).Ceil() + 42
		roundBar(img.RGBA, x-24, 137, 6, 6, cardMuted)
	}
	img.label(small, x, 149, cardMuted, stamp, false)
	return img
}

func (img cardCanvas) panel(box image.Rectangle) {
	cardPanel(img.RGBA, box.Add(image.Pt(0, 4)), color.RGBA{226, 231, 246, 255}, 32)
	cardPanel(img.RGBA, box, cardWhite, 32)
}

// Noto Sans SC, ASCII and common Chinese characters (SIL OFL, see fonts/OFL.txt).
//
//go:embed fonts/NotoSansSC-subset.ttf
var cardFontBytes []byte

var cardFont = sync.OnceValues(func() (*opentype.Font, error) {
	return opentype.Parse(cardFontBytes)
})

var (
	cardLine  = color.RGBA{226, 233, 231, 255}
	cardGreen = color.RGBA{36, 163, 144, 255}
	cardGold  = color.RGBA{246, 187, 64, 255}
	cardRed   = color.RGBA{218, 100, 84, 255}
)

func cardLabel(face font.Face, s string, width int) string {
	if font.MeasureString(face, s).Ceil() <= width {
		return s
	}
	left := fixed.I(width) - font.MeasureString(face, "…")
	for i, r := range s {
		advance, _ := face.GlyphAdvance(r)
		left -= advance
		if left < 0 {
			return s[:i] + "…"
		}
	}
	return s
}

func roundBar(img *image.RGBA, x, y, w, h int, ink color.RGBA) {
	r := min(w, h) / 2
	fill := image.NewUniform(ink)
	for i := range h {
		d := max(0, r-min(i, h-1-i))
		inset := r - int(math.Round(math.Sqrt(float64(r*r)-math.Pow(float64(d)-0.5, 2))))
		draw.Draw(img, image.Rect(x+inset, y+i, x+w-inset, y+i+1), fill, image.Point{}, draw.Src)
	}
}
