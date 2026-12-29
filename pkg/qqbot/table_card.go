package qqbot

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"time"

	"golang.org/x/image/font"
)

type tableRow struct {
	name, value, direction string
	accent                 color.RGBA
}

type tableSection struct {
	title, unit, kind, group string
	rows                     []tableRow
	accent                   color.RGBA
}

// Lists share a row only if both names fit. Amounts always have a
// dedicated right-aligned column and must remain unabridged.
func renderTable(now time.Time, title, subtitle string, sections []tableSection, footer string) []byte {
	faces, err := newCardFaces()
	if err != nil {
		return nil
	}
	defer faces.close()
	emphasis, body, small := faces.emphasis, faces.body, faces.small
	const width, pad, inset, top, bar, line, gap = cardWidth, cardPad, cardInset, cardTop, 102, 72, cardGap
	const left, right = cardLeft, cardRight
	const column = width/2 - pad
	height := top + pad - gap
	double := make([]bool, len(sections))
	for i, section := range sections {
		double[i] = section.unit == "" && len(section.rows) > 1
		for _, row := range section.rows {
			if font.MeasureString(body, row.name).Ceil() > column-2*inset {
				double[i] = false
				break
			}
		}
		count := len(section.rows)
		if double[i] {
			count = (count + 1) / 2
		}
		height += bar + line*count + gap + 16
	}
	if footer != "" {
		height += 66
	}
	canvas := newCardCanvas(height, faces, now, title, subtitle)
	img := canvas.RGBA
	y := top
	for i, section := range sections {
		count := len(section.rows)
		if double[i] {
			count = (count + 1) / 2
		}
		panel := image.Rect(pad, y, width-pad, y+bar+line*count+16)
		canvas.panel(panel)
		tint, accent := cardAccent(section.accent)
		titleX := left
		if len(section.rows) == 0 {
			roundBar(img, left, y+39, 22, 22, accent)
			titleX += 40
		} else if section.accent == cardGold || (section.unit == "" && section.accent != cardBlue) {
			cardPanel(img, image.Rect(left, y+24, left+52, y+76), tint, 18)
			if section.accent == cardGold {
				roundBar(img, left+12, y+47, 28, 6, accent)
				for k := range 12 {
					roundBar(img, left+22+k, y+36+k, 6, 6, accent)
					roundBar(img, left+22+k, y+58-k, 6, 6, accent)
				}
			} else {
				roundBar(img, left+13, y+47, 26, 6, accent)
				if section.accent == cardGreen {
					roundBar(img, left+23, y+37, 6, 26, accent)
				}
			}
			titleX += 72
		}
		unitX := right - font.MeasureString(body, section.unit).Ceil()
		titleInk := cardInk
		if section.kind == noticeListed || section.kind == noticeDelisted || section.kind == noticeJoined || section.kind == noticeLeft {
			titleInk = accent
		}
		canvas.label(emphasis, titleX, y+63, titleInk, cardLabel(emphasis, section.title, unitX-titleX-22), true)
		canvas.label(body, unitX, y+62, cardMuted, section.unit, false)
		y += bar
		if len(section.rows) == 0 {
			y = panel.Max.Y + gap
			continue
		}
		draw.Draw(img, image.Rect(left, y-3, right, y-1), image.NewUniform(cardRule), image.Point{}, draw.Src)
		for j, row := range section.rows {
			x := left
			if double[i] {
				x += j % 2 * column
			}
			if x == left && j > 0 {
				draw.Draw(img, image.Rect(left, y-1, right, y), image.NewUniform(cardRule), image.Point{}, draw.Src)
			}
			available := right - x
			ink := cardInk
			if row.value != "" {
				valueRight, valueInk := right, cardBlue
				if row.direction != "" {
					bg, fg := cardAccent(row.accent)
					badgeWidth := font.MeasureString(small, row.direction).Ceil() + 36
					cardPanel(img, image.Rect(right-badgeWidth, y+11, right, y+61), bg, 24)
					canvas.label(small, right-badgeWidth+18, y+45, fg, row.direction, true)
					valueRight -= badgeWidth + 22
					available -= badgeWidth + 22
					valueInk = fg
				}
				w := font.MeasureString(emphasis, row.value).Ceil()
				if w > available-200 {
					return nil
				}
				canvas.label(emphasis, valueRight-w, y+48, valueInk, row.value, true)
				available -= w + inset
				ink = cardMuted
			}
			if double[i] {
				available = column - 2*inset
			}
			canvas.label(body, x, y+47, ink, cardLabel(body, row.name, available), false)
			if !double[i] || j%2 == 1 || j == len(section.rows)-1 {
				y += line
			}
		}
		y = panel.Max.Y + gap
	}
	if footer != "" {
		canvas.label(small, left-12, y+26, cardMuted, cardLabel(small, footer, right-left+24), false)
	}
	var buf bytes.Buffer
	if png.Encode(&buf, img) != nil {
		return nil
	}
	return buf.Bytes()
}
