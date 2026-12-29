package qqbot

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/i18n"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"golang.org/x/image/font"
)

func renderStatusCard(now time.Time, rows []statusGroup, group *statusGroup, model string) ([]byte, error) {
	faces, err := newCardFacesWithSizes([4]float64{39, 33, 29, 22})
	if err != nil {
		return nil, err
	}
	defer faces.close()
	const left, top = 44, 154
	width, rowHeight := 1640, 96
	title, nameKey, legendX := botText(i18n.MsgQQBotChannelStatusHeading), i18n.MsgQQBotGroupName, 358
	if group != nil {
		rowHeight = 86
		title, nameKey, legendX = group.name, i18n.MsgQQBotModelName, 826
	} else if model != "" {
		title, legendX, rowHeight = cardLabel(faces.heading, model, 640), 826, 86
	}
	const timeline, rateRight, cacheRight = 398, 1038, 1236
	badge := width - 98
	height := top + rowHeight*len(rows) + 16
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(img, img.Bounds(), image.NewUniform(cardWhite), image.Point{}, draw.Src)
	canvas := cardCanvas{img}
	drawStatusIcon(img, left, 24)
	if group == nil {
		canvas.label(faces.heading, left+73, 65, cardInk, title, true)
	} else {
		name := cardLabel(faces.heading, title, 524)
		canvas.label(faces.heading, left+73, 49, cardInk, name, true)
		canvas.label(faces.small, left+73, 82, cardMuted, group.detail, false)
		canvas.statusBadge(faces.small, left+73+font.MeasureString(faces.heading, name).Ceil()+75, 39, *group)
	}
	draw.Draw(img, image.Rect(legendX-42, 34, legendX-40, 68), image.NewUniform(cardRule), image.Point{}, draw.Src)
	canvas.statusLegend(faces.small, legendX, 59)
	stamp := now.In(time.FixedZone("CST", 8*3600)).Format("01-02 15:04") + "  UTC+8"
	canvas.label(faces.small, width-left-font.MeasureString(faces.small, stamp).Ceil(), 59, cardMuted, stamp, false)

	cardPanel(img, image.Rect(20, 100, width-20, top), color.RGBA{241, 245, 253, 255}, 12)
	canvas.label(faces.small, left, 135, cardMuted, botText(nameKey), false)
	canvas.label(faces.small, timeline, 135, cardMuted, botText(i18n.MsgQQBotStatusRecent), false)
	latency := botText(i18n.MsgQQBotStatusGroupLatency)
	canvas.label(faces.small, 1440-font.MeasureString(faces.small, latency).Ceil(), 135, cardMuted, latency, false)
	rateLabel := botText(i18n.MsgQQBotStatusRateColumn)
	cacheLabel := botText(i18n.MsgQQBotStatusCacheColumn)
	stateLabel := botText(i18n.MsgQQBotStatusStateColumn)
	canvas.label(faces.small, rateRight-font.MeasureString(faces.small, rateLabel).Ceil(), 135, cardMuted, rateLabel, false)
	canvas.label(faces.small, cacheRight-font.MeasureString(faces.small, cacheLabel).Ceil(), 135, cardMuted, cacheLabel, false)
	canvas.label(faces.small, badge-font.MeasureString(faces.small, stateLabel).Ceil()/2, 135, cardMuted, stateLabel, false)

	for i, row := range rows {
		y := top + i*rowHeight
		center := y + rowHeight/2
		if i > 0 {
			draw.Draw(img, image.Rect(left, y, width-left, y+2), image.NewUniform(cardRule), image.Point{}, draw.Src)
		}
		base := y + 43
		if row.detail == "" {
			base = center + 11
		}
		canvas.label(faces.body, left, base, cardInk, cardLabel(faces.body, row.name, timeline-left-22), true)
		canvas.label(faces.body, 1440-font.MeasureString(faces.body, row.latency).Ceil(), center+12, cardMuted, row.latency, false)
		if row.detail != "" {
			canvas.label(faces.small, left, y+75, cardMuted, cardLabel(faces.small, row.detail, timeline-left-22), false)
		}
		drawStatusMinutes(img, row.stats.Minutes, timeline, center-16, 16, 4, 34)
		rate := row.availability()
		canvas.label(faces.emphasis, rateRight-font.MeasureString(faces.emphasis, rate).Ceil(), center+13, cardInk, rate, true)
		cache := formatCacheRate(row.cache)
		canvas.label(faces.body, cacheRight-font.MeasureString(faces.body, cache).Ceil(), center+12, cardMuted, cache, false)
		canvas.statusBadge(faces.small, badge, center+1, row)
	}
	var buf bytes.Buffer
	err = png.Encode(&buf, img)
	return buf.Bytes(), err
}

func (row statusGroup) availability() string {
	if !row.stats.HasData {
		return "—"
	}
	return strconv.FormatFloat(row.stats.SuccessRate, 'f', 1, 64) + "%"
}

func drawStatusIcon(img *image.RGBA, left, top int) {
	cardPanel(img, image.Rect(left, top, left+54, top+54), cardBlue, 15)
	for i, h := range []int{14, 26, 34, 20} {
		x := left + 12 + i*8
		roundBar(img, x, top+27-h/2, 6, h, cardWhite)
	}
}

func (canvas cardCanvas) statusLegend(face font.Face, x, y int) {
	for _, item := range []struct {
		ink color.RGBA
		key string
	}{
		{cardGreen, i18n.MsgQQBotStatusSuccess},
		{cardGold, i18n.MsgQQBotStatusSlow},
		{cardRed, i18n.MsgQQBotStatusFailure},
		{cardLine, i18n.MsgQQBotStatusIdle},
	} {
		label := botText(item.key)
		cardPanel(canvas.RGBA, image.Rect(x, y-16, x+15, y-1), item.ink, 4)
		canvas.label(face, x+25, y, cardMuted, label, false)
		x += 62 + font.MeasureString(face, label).Ceil()
	}
}

func drawStatusMinutes(img *image.RGBA, minutes [30]uint8, left, top, step, gap, height int) {
	for j, state := range minutes {
		ink := cardLine
		switch state {
		case perfmetrics.MinuteFailed:
			ink = cardRed
		case perfmetrics.MinuteSlow:
			ink = cardGold
		case perfmetrics.MinuteSuccess:
			ink = cardGreen
		}
		x := left + j*step
		cardPanel(img, image.Rect(x, top, x+step-gap, top+height), ink, 4)
	}
}

func (canvas cardCanvas) statusBadge(face font.Face, x, y int, row statusGroup) {
	key, accent := i18n.MsgQQBotStatusNormal, cardGreen
	if !row.stats.HasData {
		key, accent = i18n.MsgQQBotStatusIdle, cardLine
	} else if row.stats.SuccessRate < 95 {
		key, accent = i18n.MsgQQBotStatusAbnormal, cardRed
	} else if row.stats.SuccessRate < 99 {
		key, accent = i18n.MsgQQBotStatusUnstable, cardGold
	}
	bg, ink := cardAccent(accent)
	if !row.stats.HasData {
		bg, ink = cardRule, cardMuted
	}
	label := botText(key)
	cardPanel(canvas.RGBA, image.Rect(x-50, y-22, x+50, y+22), bg, 14)
	canvas.label(face, x-font.MeasureString(face, label).Ceil()/2, y+8, ink, label, true)
}

func renderGroupStatusCard(now time.Time, row statusGroup, latency string) ([]byte, error) {
	faces, err := newCardFacesWithSizes([4]float64{51, 39, 26, 23})
	if err != nil {
		return nil, err
	}
	defer faces.close()
	const left, right = 48, cardWidth - 48
	img := image.NewRGBA(image.Rect(0, 0, cardWidth, 452))
	draw.Draw(img, img.Bounds(), image.NewUniform(cardWhite), image.Point{}, draw.Src)
	canvas := cardCanvas{img}
	drawStatusIcon(img, left, 38)
	name := cardLabel(faces.emphasis, row.name, 512)
	nameY := 64
	if row.detail == "" {
		nameY = 79
	}
	canvas.label(faces.emphasis, 124, nameY, cardInk, name, true)
	canvas.statusBadge(faces.small, 124+font.MeasureString(faces.emphasis, name).Ceil()+74, nameY-14, row)
	canvas.label(faces.small, 124, 101, cardMuted, cardLabel(faces.small, row.detail, right-124), false)
	local := now.In(time.FixedZone("CST", 8*3600))
	stamp := local.Format("01-02 15:04") + "  UTC+8"
	canvas.label(faces.small, right-font.MeasureString(faces.small, stamp).Ceil(), 64, cardMuted, stamp, false)

	cardPanel(img, image.Rect(left, 130, right, 274), color.RGBA{241, 245, 253, 255}, 20)
	for i, metric := range []struct{ key, value string }{
		{i18n.MsgQQBotStatusGroupRate, row.availability()},
		{i18n.MsgQQBotStatusCacheColumn, formatCacheRate(row.cache)},
		{i18n.MsgQQBotStatusGroupLatency, latency},
	} {
		const col = (right - left) / 3
		start := left + i*col
		if i > 0 {
			draw.Draw(img, image.Rect(start-1, 161, start+1, 243), image.NewUniform(color.RGBA{218, 226, 243, 255}), image.Point{}, draw.Src)
		}
		label := botText(metric.key)
		center := start + col/2
		canvas.label(faces.body, center-font.MeasureString(faces.body, label).Ceil()/2, 178, cardMuted, label, false)
		face := faces.heading
		if font.MeasureString(face, metric.value).Ceil() > col-32 {
			face = faces.emphasis
		}
		canvas.label(face, center-font.MeasureString(face, metric.value).Ceil()/2, 244, cardInk, metric.value, true)
	}
	canvas.label(faces.body, left, 328, cardInk, botText(i18n.MsgQQBotStatusRecent), true)
	canvas.statusLegend(faces.small, 554, 326)
	drawStatusMinutes(img, row.stats.Minutes, left, 353, 33, 6, 38)
	for i := range 4 {
		tick := local.Add(time.Duration(i*10-30) * time.Minute).Format("15:04")
		x := left + (right-left)*i/3
		w := font.MeasureString(faces.small, tick).Ceil()
		canvas.label(faces.small, max(left, min(x-w/2, right-w)), 427, cardMuted, tick, false)
	}
	var buf bytes.Buffer
	err = png.Encode(&buf, img)
	return buf.Bytes(), err
}
