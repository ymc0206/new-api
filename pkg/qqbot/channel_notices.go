package qqbot

import (
	"cmp"
	"context"
	"errors"
	"image/color"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
)

const (
	noticeFault    = "channel.fault"
	noticeRecovery = "channel.recovery"
	noticeRatio    = "group.ratio"
	noticePricing  = "group.price"
	noticeListed   = "model.listed"
	noticeDelisted = "model.delisted"
	noticeJoined   = "group.joined"
	noticeLeft     = "group.left"
)

type channelNotice struct {
	id, status int
	name       string
}

const (
	catalogMergeWindow       = 2 * time.Second
	catalogReconcileInterval = 10 * time.Minute
	noticeRetryDelay         = 5 * time.Second
)

// StartChannelNotices runs before the listener accepts writes. Establish the
// initial snapshot first, so even the first edit has a previous value.
func (r *Runtime) StartChannelNotices() {
	ctx, cancel := context.WithCancel(context.Background())
	r.stopNotices = cancel
	r.noticeQueue = make(chan channelNotice, 64)
	r.noticeJobs.Go(func() { r.runChannelNotices(ctx) })
	if !common.IsMasterNode {
		return
	}
	r.catalogEvents = make(chan struct{}, 1)
	r.catalogReset = make(chan struct{}, 1)
	state := catalogState{baselines: make(map[string]*sitePricing)}
	next := state.check(ctx, r)
	r.noticeJobs.Go(func() { r.runCatalogNotices(ctx, &state, next) })
}

// Each wake-up reads the latest public snapshot. A single pending signal
// suffices even when a save changes several settings or sync repeats it.
func (r *Runtime) QueueCatalogChange(topic string) {
	if r.catalogEvents == nil {
		return
	}
	if topic == model.SyncTopicChannels {
		r.channelsChanged.Store(true)
	}
	select {
	case r.catalogEvents <- struct{}{}:
	default:
	}
}

type catalogState struct {
	baselines map[string]*sitePricing
	appID     string
	failures  int
}

func (s *catalogState) check(ctx context.Context, r *Runtime) time.Time {
	bot := r.currentBot()
	now := time.Now()
	next := now.Add(catalogReconcileInterval)
	if bot == nil || len(bot.notifyGroups) == 0 {
		clear(s.baselines)
		s.appID = ""
		s.failures = 0
		return next
	}
	if bot.appID != s.appID {
		clear(s.baselines)
		s.appID = bot.appID
		s.failures = 0
	}
	if r.channelsChanged.Swap(false) {
		model.InvalidatePricingCache()
	}
	next = ratio_setting.NextGroupRatioBoundary(now, next)
	if bot.pollCatalogNotices(ctx, s.baselines) {
		s.failures = 0
	} else {
		retry := time.Now().Add(noticeRetryDelay << min(s.failures, 6))
		if retry.Before(next) {
			next = retry
		}
		s.failures++
	}
	return next
}

func (r *Runtime) runCatalogNotices(ctx context.Context, state *catalogState, next time.Time) {
	timer := time.NewTimer(time.Until(next))
	defer timer.Stop()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-r.catalogEvents:
			// Bound the window from the first event. A stream of writes
			// cannot postpone an existing deadline indefinitely.
			if due := time.Now().Add(catalogMergeWindow); due.Before(next) {
				next = due
				timer.Reset(time.Until(next))
			}
			continue
		case <-r.catalogReset:
		case <-timer.C:
		}
		next = state.check(ctx, r)
		timer.Reset(time.Until(next))
	}
}

func (r *Runtime) QueueChannelNotice(id int, name string, status int) {
	select {
	case r.noticeQueue <- channelNotice{id: id, name: name, status: status}:
	default:
		common.SysError(common.LogText("QQ bot channel notification queue is full"))
	}
}

type channelDelivery struct {
	notice  channelNotice
	group   string
	attempt int
}

// Retry only unsuccessful recipients. A newer transition supersedes a
// queued failure so a recovery cannot be followed by a stale outage alert.
func (r *Runtime) runChannelNotices(ctx context.Context) {
	type target struct {
		id    int
		group string
	}
	pending := make(map[target]channelDelivery)
	var appID string
	var retry <-chan time.Time
	for ctx.Err() == nil {
		var notice channelNotice
		select {
		case <-ctx.Done():
			return
		case notice = <-r.noticeQueue:
		case <-retry:
			retry = nil
		}
		bot := r.currentBot()
		if bot == nil {
			clear(pending)
			appID = ""
			continue
		}
		if bot.appID != appID {
			clear(pending)
			appID = bot.appID
		}
		if notice.id != 0 {
			for _, group := range bot.notifyGroups {
				pending[target{notice.id, group}] = channelDelivery{notice: notice, group: group}
			}
		}
		messages := make(map[channelNotice]botMessage)
		for k, d := range pending {
			if notice.id != 0 && k.id != notice.id {
				continue
			}
			if !slices.Contains(bot.notifyGroups, d.group) {
				delete(pending, k)
				continue
			}
			msg, ok := messages[d.notice]
			if !ok {
				msg = bot.channelMessage(d.notice)
				messages[d.notice] = msg
			}
			if msg.text == "" || bot.sendGroupNotice(ctx, d.group, msg) || d.attempt >= 3 {
				delete(pending, k)
				continue
			}
			d.attempt++
			pending[k] = d
		}
		if len(pending) > 0 && retry == nil {
			retry = time.After(noticeRetryDelay)
		}
	}
}

func (b *Bot) channelMessage(notice channelNotice) botMessage {
	kind, key, accent := noticeFault, i18n.MsgQQBotChannelFault, cardRed
	if notice.status == common.ChannelStatusEnabled {
		kind, key, accent = noticeRecovery, i18n.MsgQQBotChannelRecovered, cardGreen
	}
	if slices.Contains(b.disabledNotifications, kind) {
		return botMessage{}
	}
	return channelNoticeMessage(b.now(), notice, key, accent)
}

func channelNoticeMessage(now time.Time, notice channelNotice, key string, accent color.RGBA) botMessage {
	name := qqLabel(notice.name)
	if name == "" {
		name = "#" + strconv.Itoa(notice.id)
	}
	title := botText(key)
	plain := title + "\n" + name
	return botMessage{
		text: plain, markdown: messageHeading(title) + "\n\n> " + markdownEscape.Replace(name),
		filename: "channel.png",
		image:    renderTable(now, strings.TrimLeft(title, "🔴🟢 "), "", []tableSection{{title: name, accent: accent}}, ""),
	}
}

func (b *Bot) sendGroupNotice(ctx context.Context, group string, msg botMessage) bool {
	sendCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stop := context.AfterFunc(b.ctx, cancel)
	defer stop()
	err := b.sendMessage(sendCtx, groupMessage{GroupID: group}, msg)
	if err != nil && b.ctx.Err() == nil {
		logger.LogWarn(ctx, common.LogText("QQ bot notification failed: %v", err))
	}
	// Stop scheduling this notice after permanent rejection or uncertain delivery.
	// A new price or channel event will independently evaluate the current recipients.
	if failure, ok := errors.AsType[*qqAPIError](err); ok {
		code := cmp.Or(failure.ErrCode, failure.Code)
		if failure.status == http.StatusTooManyRequests || code/10000000 == 4 {
			return true
		}
		if code == 0 && failure.status/100 == 4 && failure.status != http.StatusRequestTimeout {
			return true
		}
	}
	return err == nil || errors.Is(err, errQQUnconfirmed)
}

func (b *Bot) pollCatalogNotices(ctx context.Context, baselines map[string]*sitePricing) bool {
	maps.DeleteFunc(baselines, func(group string, _ *sitePricing) bool {
		return !slices.Contains(b.notifyGroups, group)
	})
	if len(b.notifyGroups) == 0 {
		return true
	}
	var current sitePricing
	failure := b.publicSiteResponse(ctx, "/api/pricing", &current)
	if failure == i18n.MsgQQBotSiteQueryPrivate {
		clear(baselines)
		return true
	}
	if failure != "" || !current.Success {
		return false
	}
	delivered := true
	messages := make(map[*sitePricing]botMessage)
	for _, group := range b.notifyGroups {
		previous := baselines[group]
		if previous == nil {
			baselines[group] = &current
			continue
		}
		message, found := messages[previous]
		if !found {
			message = catalogNotice(b.now(), *previous, current, b.disabledNotifications...)
			messages[previous] = message
		}
		if message.text == "" || b.sendGroupNotice(ctx, group, message) {
			baselines[group] = &current
		} else {
			delivered = false
		}
	}
	return delivered
}

// Each item is a change, not necessarily a distinct model. Keep group
// membership separate from listings and from per-request price changes.
func catalogNotice(now time.Time, previous, current sitePricing, disabled ...string) botMessage {
	sections := catalogChanges(previous, current, disabled)
	if len(sections) == 0 {
		return botMessage{}
	}
	total := 0
	for _, section := range sections {
		total += len(section.rows)
	}
	heading := catalogHeading(sections)
	title := botText(i18n.MsgQQBotCatalogChanges, map[string]any{"Count": total, "Title": heading})
	msg := botMessage{text: catalogNoticeText(sections, total, title), filename: "catalog.png", caption: strings.TrimSpace(withSiteLink("", "pricing"))}
	// The card heading already identifies a single change type and its count.
	if len(sections) == 1 {
		section := &sections[0]
		switch section.kind {
		case noticeRatio:
			section.title = botText(i18n.MsgQQBotGroupName)
		case noticeListed, noticeDelisted:
			section.title = botText(i18n.MsgQQBotModelName)
		default:
			section.title = section.group
		}
	}

	// Fit a busy update in one message, sharing space across change types.
	sections = sections[:min(len(sections), 8)]
	shown := 0
	limits := make([]int, len(sections))
	for shown < min(total, 32) {
		start := shown
		for i, section := range sections {
			if limits[i] < len(section.rows) {
				limits[i]++
				shown++
				if shown == 32 {
					break
				}
			}
		}
		if shown == start {
			break
		}
	}
	for i, limit := range limits {
		sections[i].rows = sections[i].rows[:limit]
	}
	footer := ""
	if shown < total {
		footer = botText(i18n.MsgQQBotCatalogMore, map[string]any{"Count": total - shown})
	}
	msg.image = renderTable(now, heading, botText(i18n.MsgQQBotChangeCount, map[string]any{"Count": total}), sections, footer)
	return msg
}

// Derive the heading from all enabled changes before the preview is shortened.
func catalogHeading(sections []tableSection) string {
	var listed, delisted, joined, left, ratios, prices bool
	for _, section := range sections {
		switch section.kind {
		case noticeListed:
			listed = true
		case noticeDelisted:
			delisted = true
		case noticeJoined:
			joined = true
		case noticeLeft:
			left = true
		case noticeRatio:
			ratios = true
		case noticePricing:
			prices = true
		}
	}
	membership := joined || left
	switch {
	case (ratios || prices) && (listed || delisted || membership):
		return botText(i18n.MsgQQBotCatalogTitle)
	case ratios && prices:
		return botText(i18n.MsgQQBotPricingTitle)
	case ratios:
		return botText(i18n.MsgQQBotRatioTitle)
	case prices:
		return botText(i18n.MsgQQBotPriceChangeTitle)
	case membership && (listed || delisted):
		return botText(i18n.MsgQQBotModelChangesTitle)
	case joined && left:
		return botText(i18n.MsgQQBotMembershipTitle)
	case joined:
		return botText(i18n.MsgQQBotJoinedTitle)
	case left:
		return botText(i18n.MsgQQBotLeftTitle)
	case listed && delisted:
		return botText(i18n.MsgQQBotAvailabilityTitle)
	case listed:
		return botText(i18n.MsgQQBotListedTitle)
	default:
		return botText(i18n.MsgQQBotDelistedTitle)
	}
}

func priceChangeRow(name, key string, oldPrice, newPrice float64) tableRow {
	row := tableRow{name: qqLabel(name), value: botText(key, map[string]any{"Old": oldPrice, "New": newPrice})}
	if newPrice > oldPrice {
		row.direction = botText(i18n.MsgQQBotIncrease)
		row.accent = cardRed
	} else if newPrice < oldPrice {
		row.direction = botText(i18n.MsgQQBotDecrease)
		row.accent = cardGreen
	}
	return row
}

func catalogNoticeText(sections []tableSection, total int, title string) string {
	// Bound the preview even for short names. Reserve room for the footer and
	// link, and share the available rows across sections before showing extras.
	const maxSections, maxItems = 6, 10
	sections = sections[:min(len(sections), maxSections)]
	lines := []string{title}
	shown, budget := 0, 1400
	for i, section := range sections {
		heading := "\n" + section.title
		if len(sections) == 1 {
			heading = ""
			if section.group != "" {
				heading = "\n" + section.group
			}
		}
		limit := len(section.rows)
		if total > maxItems {
			limit = min(limit, 4, (maxItems-shown)/(len(sections)-i))
		}
		for j, item := range section.rows[:limit] {
			line := "• " + item.name
			if item.value != "" {
				line += "：" + item.value
			}
			if item.direction != "" {
				line += "（" + item.direction + "）"
			}
			if j == 0 {
				line = heading + "\n" + line
			}
			size := utf8.RuneCountInString(line) + 1
			if size > budget {
				break
			}
			lines = append(lines, line)
			budget -= size
			shown++
		}
	}
	if shown < total {
		lines = append(lines, "\n"+botText(i18n.MsgQQBotCatalogMore, map[string]any{"Count": total - shown}))
	}
	return withSiteLink(strings.Join(lines, "\n"), "pricing")
}

func catalogChanges(previous, current sitePricing, disabled []string) []tableSection {
	showRatio := !slices.Contains(disabled, noticeRatio)
	showPricing := !slices.Contains(disabled, noticePricing)
	showListed := !slices.Contains(disabled, noticeListed)
	showDelisted := !slices.Contains(disabled, noticeDelisted)
	showJoined := !slices.Contains(disabled, noticeJoined)
	showLeft := !slices.Contains(disabled, noticeLeft)
	oldModels := make(map[string]siteModelPrice, len(previous.Data))
	newModels := make(map[string]siteModelPrice, len(current.Data))
	for _, item := range previous.Data {
		oldModels[item.Name] = item
	}
	for _, item := range current.Data {
		newModels[item.Name] = item
	}

	var listed, delisted, ratios []tableRow
	joined := make(map[string][]tableRow)
	left := make(map[string][]tableRow)
	prices := make(map[string][]tableRow)
	for _, group := range slices.Sorted(maps.Keys(current.GroupRatios)) {
		price := current.GroupRatios[group]
		if before, ok := previous.GroupRatios[group]; ok && showRatio && before != price {
			ratios = append(ratios, priceChangeRow(group, i18n.MsgQQBotGroupPriceChanged, before, price))
		}
	}
	for _, name := range slices.Sorted(maps.Keys(newModels)) {
		item := newModels[name]
		before, exists := oldModels[name]
		if !exists {
			if showListed {
				listed = append(listed, tableRow{name: qqLabel(name)})
			}
			continue
		}
		for _, group := range item.Groups {
			if showJoined && !slices.Contains(before.Groups, group) {
				joined[group] = append(joined[group], tableRow{name: name})
			}
		}
		for _, group := range before.Groups {
			if _, visible := current.GroupRatios[group]; visible && showLeft && !slices.Contains(item.Groups, group) {
				left[group] = append(left[group], tableRow{name: name})
			}
		}
		if !showPricing {
			continue
		}
		for group, price := range item.GroupPrices {
			oldPrice, hadOverride := before.GroupPrices[group]
			if hadOverride && price == oldPrice {
				continue
			}
			if hadOverride {
				prices[group] = append(prices[group], priceChangeRow(name, i18n.MsgQQBotGroupOverrideChanged, oldPrice, price))
				continue
			}
			prices[group] = append(prices[group], tableRow{name: qqLabel(name), value: botText(i18n.MsgQQBotGroupOverrideAdded, map[string]any{"New": price})})
		}
		for group := range before.GroupPrices {
			if _, ok := item.GroupPrices[group]; !ok && slices.Contains(item.Groups, group) {
				prices[group] = append(prices[group], tableRow{name: qqLabel(name), value: botText(i18n.MsgQQBotGroupOverrideRemoved)})
			}
		}
	}
	for _, name := range slices.Sorted(maps.Keys(oldModels)) {
		if _, exists := newModels[name]; showDelisted && !exists {
			delisted = append(delisted, tableRow{name: qqLabel(name)})
		}
	}

	// Give each kind of change a slot before listing more groups of the same kind.
	var sections, extra []tableSection
	for _, section := range []tableSection{
		{kind: noticeListed, title: i18n.MsgQQBotModelListed, rows: listed, accent: cardGreen},
		{kind: noticeDelisted, title: i18n.MsgQQBotModelDelisted, rows: delisted, accent: cardRed},
		{kind: noticeRatio, title: i18n.MsgQQBotGroupRatios, rows: ratios, accent: cardGold, unit: botText(i18n.MsgQQBotChange)},
	} {
		if len(section.rows) > 0 {
			section.title = botText(section.title, map[string]any{"Count": len(section.rows)})
			sections = append(sections, section)
		}
	}
	for _, category := range []struct {
		key, kind string
		groups    map[string][]tableRow
	}{
		{i18n.MsgQQBotGroupPricing, noticePricing, prices},
		{i18n.MsgQQBotModelGroupListed, noticeJoined, joined},
		{i18n.MsgQQBotModelGroupDelisted, noticeLeft, left},
	} {
		for i, group := range slices.Sorted(maps.Keys(category.groups)) {
			items := category.groups[group]
			if category.key != i18n.MsgQQBotGroupPricing {
				items = slices.Compact(items)
				for j := range items {
					items[j].name = qqLabel(items[j].name)
				}
			}
			title := botText(category.key, map[string]any{"Group": qqLabel(group), "Count": len(items)})
			section := tableSection{kind: category.kind, group: botText(i18n.MsgQQBotTargetGroup, map[string]any{"Group": qqLabel(group)}), title: title, rows: items, accent: cardGreen}
			switch category.key {
			case i18n.MsgQQBotGroupPricing:
				section.accent = cardGold
				section.unit = botText(i18n.MsgQQBotChange)
			case i18n.MsgQQBotModelGroupDelisted:
				section.accent = cardRed
			}
			if i == 0 {
				sections = append(sections, section)
			} else {
				extra = append(extra, section)
			}
		}
	}
	return append(sections, extra...)
}
