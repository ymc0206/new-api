package qqbot

import (
	"cmp"
	"context"
	"maps"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/shopspring/decimal"
)

const siteResultLimit = 6

func siteCommand(text string) (string, string) {
	body := strings.TrimPrefix(strings.TrimSpace(text), "/")
	name, argument := body, ""
	if i := strings.IndexFunc(body, unicode.IsSpace); i >= 0 {
		name, argument = body[:i], strings.TrimSpace(body[i:])
	}
	switch strings.ToLower(name) {
	case "查错", "查錯", "诊断", "診斷", "diagnose":
		return "diagnose", argument
	case "线路", "線路", "分组", "分組", "route", "group":
		return "route", argument
	case "models", "模型":
		return "models", argument
	case "price", "价格", "價格":
		return "price", argument
	case "全部分组状态", "全部分組狀態":
		if argument == "" {
			return "group-health", ""
		}
		if page, err := strconv.Atoi(argument); err == nil && page > 0 {
			return "overview-page", argument
		}
	case "分组状态", "分組狀態":
		return "group-health", argument
	case "模型状态", "模型狀態":
		if argument != "" {
			return "model-health", argument
		}
	case "status", "状态", "狀態", "网站状态", "網站狀態", "channels", "渠道状态", "渠道狀態":
		return "status", argument
	case "", "help", "帮助", "幫助", "菜单", "選單":
		if body == name {
			return "menu", ""
		}
	}
	return "", ""
}

// publicSiteResponse uses the ordinary dashboard endpoints as a guest. Bot
// credentials, model API keys and incoming QQ headers never reach these routes.
func (b *Bot) publicSiteResponse(ctx context.Context, path string, data any) string {
	if b.gateway == nil {
		return i18n.MsgQQBotSiteQueryUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://localhost"+path, nil)
	if err != nil {
		return i18n.MsgQQBotSiteQueryUnavailable
	}
	req.RemoteAddr = "127.0.0.1:0"
	req.RequestURI = req.URL.RequestURI()
	response := &gatewayResponseWriter{header: make(http.Header), limit: 8 << 20}
	b.gateway.ServeHTTP(response, req)
	switch response.status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return i18n.MsgQQBotSiteQueryPrivate
	case http.StatusOK:
		if !response.truncated && common.Unmarshal(response.body.Bytes(), data) == nil {
			return ""
		}
	}
	return i18n.MsgQQBotSiteQueryUnavailable
}

type sitePricing struct {
	UsableGroups map[string]struct {
		Description string `json:"desc"`
	} `json:"usable_group"`
	Data        []siteModelPrice   `json:"data"`
	Success     bool               `json:"success"`
	GroupRatios map[string]float64 `json:"group_ratio"`
}

type siteModelPrice struct {
	Name            string              `json:"model_name"`
	Groups          []string            `json:"enable_groups"`
	GroupPrices     map[string]float64  `json:"group_request_prices"`
	QuotaType       int                 `json:"quota_type"`
	ModelPrice      *float64            `json:"model_price"`
	ModelRatio      *float64            `json:"model_ratio"`
	CompletionRatio *float64            `json:"completion_ratio"`
	CacheReadRatio  *float64            `json:"cache_ratio"`
	CacheWriteRatio *float64            `json:"create_cache_ratio"`
	BillingMode     string              `json:"billing_mode"`
	PluginVariants  []common.RawMessage `json:"billing_plugin_variants"`
}

func (b *Bot) modelList(ctx context.Context, keyword string) botMessage {
	var pricing sitePricing
	if failure := b.publicSiteResponse(ctx, "/api/pricing", &pricing); failure != "" {
		return botMessage{text: botText(failure)}
	}
	if !pricing.Success {
		return botMessage{text: botText(i18n.MsgQQBotSiteQueryUnavailable)}
	}
	names := make([]string, 0, len(pricing.Data))
	keyword = strings.ToLower(keyword)
	for _, item := range pricing.Data {
		if item.Name != "" && strings.Contains(strings.ToLower(item.Name), keyword) {
			names = append(names, item.Name)
		}
	}
	slices.Sort(names)
	names = slices.Compact(names)
	if len(names) == 0 {
		return botMessage{text: botText(i18n.MsgQQBotNoModels)}
	}
	title := botText(i18n.MsgQQBotModelList)
	summary := botText(i18n.MsgQQBotModelsFound, map[string]any{"Count": len(names)})
	result := "【" + title + "】" + summary + "\n" + modelPreview(names)
	md := []string{messageHeading(title), "", summary, ""}
	var rows []tableRow
	var labels []string
	for _, name := range names[:min(len(names), siteResultLimit)] {
		label := qqLabel(name)
		rows = append(rows, tableRow{name: label})
		labels = append(labels, label)
		md = append(md, "- "+markdownEscape.Replace(label))
	}
	footer := ""
	if len(names) > siteResultLimit {
		hint := botText(i18n.MsgQQBotMoreModels)
		result += "\n\n" + hint
		footer = botText(i18n.MsgQQBotModelOverflow, map[string]any{"Count": len(names) - siteResultLimit}) + " · " + hint
		md = append(md, "", "> "+footer)
	}
	return botMessage{
		text:     withSiteLink(result, "pricing"),
		markdown: withSiteLink(strings.Join(md, "\n"), "pricing"),
		filename: "models.png", caption: withSiteLink(strings.Join(labels, "\n"), "pricing"),
		image: renderTable(b.now(), title, summary, []tableSection{{title: botText(i18n.MsgQQBotModelName), rows: rows, accent: cardBlue}}, footer),
	}
}

func modelPreview(names []string) string {
	var lines []string
	for _, name := range names[:min(len(names), siteResultLimit)] {
		lines = append(lines, "• "+qqLabel(name))
	}
	if len(names) > siteResultLimit {
		lines = append(lines, botText(i18n.MsgQQBotModelOverflow, map[string]any{"Count": len(names) - siteResultLimit}))
	}
	return strings.Join(lines, "\n")
}

func (b *Bot) modelPrice(ctx context.Context, name string) botMessage {
	var pricing sitePricing
	if failure := b.publicSiteResponse(ctx, "/api/pricing", &pricing); failure != "" {
		return botMessage{text: botText(failure)}
	}
	if !pricing.Success {
		return botMessage{text: botText(i18n.MsgQQBotSiteQueryUnavailable)}
	}
	for _, item := range pricing.Data {
		if item.Name != name {
			continue
		}
		var base, unit string
		var rows []tableRow
		switch {
		case item.BillingMode != "" && item.BillingMode != "ratio", len(item.PluginVariants) > 0:
			// The model square renders request-dependent and plugin rules.
		case item.QuotaType == 1 && isPriceNumber(item.ModelPrice):
			price := decimal.NewFromFloat(*item.ModelPrice).String()
			unit = botText(i18n.MsgQQBotCallUnit)
			rows = append(rows, tableRow{name: botText(i18n.MsgQQBotCall), value: price})
			base = botText(i18n.MsgQQBotPerCallPrice, map[string]any{
				"Price": price,
			})
		case item.QuotaType == 0 && isPriceNumber(item.ModelRatio) && isPriceNumber(item.CompletionRatio):
			// Match the public model square's base USD credits per million tokens.
			input := decimal.NewFromFloat(*item.ModelRatio).Mul(decimal.NewFromInt(2))
			output := input.Mul(decimal.NewFromFloat(*item.CompletionRatio)).String()
			unit = botText(i18n.MsgQQBotTokenUnit)
			rows = append(rows, tableRow{name: botText(i18n.MsgQQBotInput), value: input.String()}, tableRow{name: botText(i18n.MsgQQBotOutput), value: output})
			base = botText(i18n.MsgQQBotTokenPrice, map[string]any{
				"Input": input.String(), "Output": output,
			})
			if isPriceNumber(item.CacheReadRatio) {
				price := input.Mul(decimal.NewFromFloat(*item.CacheReadRatio)).String()
				rows = append(rows, tableRow{name: botText(i18n.MsgQQBotCacheRead), value: price})
				base += "\n" + botText(i18n.MsgQQBotCacheReadPrice, map[string]any{
					"Price": price,
				})
			}
			if isPriceNumber(item.CacheWriteRatio) {
				price := input.Mul(decimal.NewFromFloat(*item.CacheWriteRatio)).String()
				rows = append(rows, tableRow{name: botText(i18n.MsgQQBotCacheWrite), value: price})
				base += "\n" + botText(i18n.MsgQQBotCacheWritePrice, map[string]any{
					"Price": price,
				})
			}
		}
		if base == "" {
			base = botText(i18n.MsgQQBotComplexPrice)
		} else {
			base += "\n\n" + botText(i18n.MsgQQBotPriceNote)
		}
		title := botText(i18n.MsgQQBotPriceHeading, map[string]any{"Name": qqLabel(item.Name)})
		path := "pricing/" + url.PathEscape(item.Name)
		msg := groupAnswer(withSiteLink(title+"\n"+base, path))
		if len(rows) > 0 {
			msg.filename = "price.png"
			msg.caption = withSiteLink(title, path)
			msg.image = renderTable(b.now(), botText(i18n.MsgQQBotPriceTable), qqLabel(item.Name), []tableSection{
				{title: botText(i18n.MsgQQBotPriceItem), unit: unit, rows: rows, accent: cardGreen},
			}, botText(i18n.MsgQQBotPriceNote))
		}
		return msg
	}
	if !b.commandEnabled(false, "models") {
		return botMessage{text: botText(i18n.MsgQQBotNoModels)}
	}
	return botMessage{text: botText(i18n.MsgQQBotPriceModelMissing)}
}

func isPriceNumber(value *float64) bool {
	return value != nil && *value >= 0 && !math.IsInf(*value, 0) && !math.IsNaN(*value)
}

const (
	botStatusPath     = "/api/uptime/status?source=requests&view=qqbot"
	maxStatusGroups   = 16
	statusRowsPerPage = 12
)

type statusGroup struct {
	name    string
	stats   perfmetrics.AvailabilitySummary
	cache   *float64
	detail  string
	latency string
}

type statusSelectionKey struct{}
type statusSelection struct {
	group, model string
	names        []string
	page, pages  int
}

// SelectedStatusModels is set only on the local guest request after matching
// the public catalog. HTTP parameters cannot select arbitrary log identifiers.
func SelectedStatusModels(ctx context.Context) (string, []string) {
	selected, _ := ctx.Value(statusSelectionKey{}).(statusSelection)
	if selected.group == "" {
		return "", nil
	}
	return selected.group, selected.names
}

// SelectedStatusGroups limits a model comparison to its public groups.
func SelectedStatusGroups(ctx context.Context) (string, []string) {
	selected, _ := ctx.Value(statusSelectionKey{}).(statusSelection)
	if selected.model == "" {
		return "", nil
	}
	return selected.model, selected.names
}

func (pricing sitePricing) statusGroups() map[string][]string {
	models := make(map[string][]string)
	for name := range pricing.GroupRatios {
		models[name] = nil
	}
	for _, item := range pricing.Data {
		if !publicMetricName(item.Name) {
			continue
		}
		for _, name := range item.Groups {
			if _, ok := pricing.GroupRatios[name]; pricing.GroupRatios != nil && !ok && name != "all" {
				continue
			}
			models[name] = append(models[name], item.Name)
		}
	}

	return models
}

// A bare name in conversation may be unrelated to status. Return false
// for an unrecognized phrase so chat can interpret the original message.
func (b *Bot) replyChannelStatus(ctx context.Context, event groupMessage, command, group string) bool {
	var pricing sitePricing
	if failure := b.publicSiteResponse(ctx, "/api/pricing", &pricing); failure != "" || !pricing.Success {
		if command == "conversation" && !modelVersion.MatchString(group) {
			return false
		}
		if command == "model-health" || command == "route" || command == "conversation" {
			if failure == "" {
				failure = i18n.MsgQQBotSiteQueryUnavailable
			}
			b.reply(ctx, event, botText(failure))
			return true
		}
		pricing = sitePricing{}
	}
	models := pricing.statusGroups()
	page := 1
	if command == "overview-page" {
		page, _ = strconv.Atoi(group)
		group = ""
	}
	if group != "" {
		// Try full catalog names before treating a trailing number as a page.
		_, exactGroup := models[group]
		if command == "conversation" && !exactGroup {
			var match string
			for name := range pricing.GroupRatios {
				if name == "all" || !strings.EqualFold(name, group) || !publicMetricName(name) {
					continue
				}
				if match != "" {
					return false
				}
				match = name
			}
			if match != "" {
				group, exactGroup = match, true
			}
		}
		matches := pricing.statusModels(group)
		if command == "conversation" && !exactGroup && len(matches) == 0 {
			if !modelVersion.MatchString(group) {
				return false
			}
			b.reply(ctx, event, botText(i18n.MsgQQBotNoModels))
			return true
		}
		if len(matches) == 0 && (!exactGroup || command == "model-health") {
			if i := strings.LastIndexByte(group, ' '); i > 0 {
				if n, err := strconv.Atoi(group[i+1:]); err == nil && n > 0 {
					group, page = strings.TrimSpace(group[:i]), n
					_, exactGroup = models[group]
					matches = pricing.statusModels(group)
				}
			}
		}
		if command == "model-health" || (!exactGroup && len(matches) > 0) {
			if !b.commandEnabled(false, "status") {
				return true
			}
			msg := b.modelStatus(ctx, pricing, matches, page)
			if len(msg.turn.subject.choices) > 0 {
				msg.turn.question = "模型状态 " + group
				msg.turn.answer = msg.text
			}
			b.replyMessage(ctx, event, msg)
			return true
		}
		if command == "route" {
			if !exactGroup && !commandQuestion.MatchString(group) && !routeQuestion.MatchString(group) {
				b.reply(ctx, event, botText(i18n.MsgQQBotStatusUnknown))
				return true
			}
			b.replyMessage(ctx, event, groupAnswer(pricing.groupDescription(group)))
			return true
		}
		if !publicMetricName(group) {
			b.reply(ctx, event, botText(i18n.MsgQQBotNoChannelSamples))
			return true
		}
	}
	b.replyMessage(ctx, event, b.groupStatus(ctx, pricing, models, group, page))
	return true
}

// Commands and AI tools share the same guest-visible status, time windows and card.
func (b *Bot) groupStatus(ctx context.Context, pricing sitePricing, models map[string][]string, group string, page int) botMessage {
	globalModels := models["all"]
	delete(models, "all")
	pages := 1
	var selection statusSelection
	if group != "" {
		if items, ok := models[group]; ok {
			items = append(items, globalModels...)
			slices.Sort(items)
			items = slices.Compact(items)
			models[group] = items
			pages = max(1, (len(items)+statusRowsPerPage-1)/statusRowsPerPage)
			if page > pages {
				return groupAnswer(botText(i18n.MsgQQBotStatusPageMissing, map[string]any{"Pages": pages}))
			}
			start := (page - 1) * statusRowsPerPage
			if len(items) > 0 {
				selection = statusSelection{group: group, names: items[start:min(start+statusRowsPerPage, len(items))], page: page, pages: pages}
				ctx = context.WithValue(ctx, statusSelectionKey{}, selection)
			}
		}
	}
	var status struct {
		Success bool
		Overall perfmetrics.AvailabilitySummary
		Groups  map[string]perfmetrics.AvailabilitySummary
		Models  map[string]perfmetrics.AvailabilitySummary
	}
	if failure := b.publicSiteResponse(ctx, botStatusPath, &status); failure != "" {
		return groupAnswer(botText(failure))
	}
	if !status.Success {
		return groupAnswer(botText(i18n.MsgQQBotSiteQueryUnavailable))
	}
	for name := range status.Groups {
		if _, ok := models[name]; !ok && pricing.GroupRatios == nil {
			models[name] = nil
		}
	}
	for name := range models {
		if name == "all" || !publicMetricName(name) {
			delete(models, name)
		}
	}
	names := slices.Collect(maps.Keys(models))
	if group != "" {
		if _, ok := models[group]; !ok {
			key := i18n.MsgQQBotNoChannelSamples
			if pricing.Success {
				key = i18n.MsgQQBotStatusUnknown
			}
			return groupAnswer(botText(key))
		}
		names = []string{group}
	}
	slices.SortFunc(names, func(a, b string) int {
		left, right := status.Groups[a], status.Groups[b]
		if left.HasData != right.HasData {
			if left.HasData {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(left.SuccessRate, right.SuccessRate), strings.Compare(a, b))
	})
	visible := names
	if group == "" {
		pages = max(1, (len(names)+maxStatusGroups-1)/maxStatusGroups)
		if page < 1 || page > pages {
			return groupAnswer(botText(i18n.MsgQQBotOverviewPageMissing, map[string]any{"Pages": pages}))
		}
		start := (page - 1) * maxStatusGroups
		visible = names[start:min(start+maxStatusGroups, len(names))]
	}
	var healthGroups []string
	for _, name := range visible {
		if _, ok := pricing.GroupRatios[name]; ok {
			healthGroups = append(healthGroups, name)
		}
	}
	// Read hourly metrics only for groups exposed by the guest catalog.
	// A missing/disabled cache monitor is different from a measured 0%.
	health, err := b.queryHealth(ctx, healthGroups, "")
	if err != nil {
		health = nil
	}
	caption := formatSiteStatus(botText(i18n.MsgQQBotStatusWindow), status.Overall, nil)
	if group != "" {
		caption = botText(i18n.MsgQQBotStatusWindow) + " · " + formatSiteStatus(group, status.Groups[group], health[group].CacheHitRate)
	}
	lines := []string{caption}
	latency := "—"
	if current, ok := health[group]; group != "" && ok {
		latency = strconv.FormatInt(current.LatencyMs, 10) + " ms"
		lines = append(lines, botText(i18n.MsgQQBotStatusGroupLatency)+" "+latency)
	}
	rows := make([]statusGroup, 0, len(visible))
	for _, name := range visible {
		row := statusRow(name, status.Groups[name], health)
		var detail []string
		if ratio, ok := pricing.GroupRatios[name]; ok {
			detail = append(detail, botText(i18n.MsgQQBotStatusRatio, map[string]any{"Ratio": strconv.FormatFloat(ratio, 'f', -1, 64)}))
		}
		items := models[name]
		if group == "" {
			items = append(items, globalModels...)
			slices.Sort(items)
			items = slices.Compact(items)
		}
		if len(items) > 0 {
			detail = append(detail, botText(i18n.MsgQQBotStatusModelCount, map[string]any{"Count": len(items)}))
		}
		row.detail = strings.Join(detail, " · ")
		rows = append(rows, row)
		if group == "" {
			lines = append(lines, "• "+formatSiteStatus(name, row.stats, row.cache)+" · "+botText(i18n.MsgQQBotStatusGroupLatency)+" "+row.latency)
		}
	}
	if len(selection.names) > 0 {
		var hourly map[string]perfmetrics.GroupHealth
		if _, ok := pricing.GroupRatios[group]; ok {
			hourly, err = b.queryModelHealth(ctx, group, selection.names)
			if err != nil {
				hourly = nil
			}
		}
		msg := selection.message(b.now(), rows[0], caption, status.Models, hourly)
		msg.turn = chatTurn{question: "分组状态 " + group, answer: caption, subject: statusSubject{group: group, page: page}}
		return msg
	}
	if group == "" && pages > 1 {
		caption += " · " + strconv.Itoa(page) + "/" + strconv.Itoa(pages)
		if page < pages {
			caption += "\n" + botText(i18n.MsgQQBotOverviewNextPage, map[string]any{"Page": page + 1})
		}
		lines[0] = caption
	} else if len(names) > 1 {
		caption += "\n" + botText(i18n.MsgQQBotStatusHint)
	}
	msg := groupAnswer(withSiteLink(strings.Join(lines, "\n"), "site-status"))
	if len(rows) > 0 {
		if group != "" {
			msg.image, err = renderGroupStatusCard(b.now(), rows[0], latency)
		} else {
			msg.image, err = renderStatusCard(b.now(), rows, nil, "")
		}
		if err != nil {
			msg.image = nil
		}
		msg.filename = "status.png"
		msg.caption = withSiteLink(caption, "site-status")
	}
	if group == "" && len(healthGroups) > 0 {
		msg.turn = chatTurn{question: "分组状态", answer: lines[0], subject: statusSubject{overview: true, page: page}}
	} else if _, ok := pricing.GroupRatios[group]; group != "" && ok {
		msg.turn = chatTurn{question: "分组状态 " + group, answer: lines[0], subject: statusSubject{group: group}}
	}
	return msg
}

func (selection statusSelection) message(now time.Time, detail statusGroup, caption string, stats map[string]perfmetrics.AvailabilitySummary, hourly map[string]perfmetrics.GroupHealth) botMessage {
	page, pages := selection.page, selection.pages
	if pages > 1 {
		pageLabel := strconv.Itoa(page) + "/" + strconv.Itoa(pages)
		detail.detail += " · " + pageLabel
		caption += " · " + pageLabel
		if page < pages {
			caption += "\n" + botText(i18n.MsgQQBotStatusNextPage, map[string]any{"Group": selection.group, "Page": page + 1})
		}
	}
	lines := []string{caption}
	modelRows := make([]statusGroup, 0, len(selection.names))
	for _, name := range selection.names {
		m := statusRow(name, stats[name], hourly)
		modelRows = append(modelRows, m)
		lines = append(lines, m.summary())
	}
	msg := groupAnswer(withSiteLink(strings.Join(lines, "\n"), "site-status"))
	if data, err := renderStatusCard(now, modelRows, &detail, ""); err == nil {
		msg.image, msg.filename, msg.caption = data, "status.png", withSiteLink(caption, "site-status")
	}
	return msg
}

func statusRow(name string, stats perfmetrics.AvailabilitySummary, hourly map[string]perfmetrics.GroupHealth) statusGroup {
	row := statusGroup{name: name, stats: stats, latency: "—"}
	if h, ok := hourly[name]; ok {
		row.cache = h.CacheHitRate
		row.latency = strconv.FormatInt(h.LatencyMs, 10) + " ms"
	}
	return row
}

func (row statusGroup) summary() string {
	return "• " + qqLabel(row.name) + " · " + botText(i18n.MsgQQBotStatusModelLine, map[string]any{"Rate": row.availability(), "Cache": formatCacheRate(row.cache), "Latency": row.latency})
}

func formatCacheRate(rate *float64) string {
	if rate == nil {
		return "—"
	}
	return strconv.FormatFloat(*rate, 'f', 1, 64) + "%"
}

func formatSiteStatus(name string, stats perfmetrics.AvailabilitySummary, cache *float64) string {
	name = qqLabel(name)
	line := name + " · " + botText(i18n.MsgQQBotNoChannelSamples)
	if stats.HasData {
		line = botText(i18n.MsgQQBotChannelStatusLine, map[string]any{
			"Name": name, "Rate": strconv.FormatFloat(stats.SuccessRate, 'f', 1, 64),
		})
	}
	if cache != nil {
		line += " · " + botText(i18n.MsgQQBotCacheRate, map[string]any{"Rate": formatCacheRate(cache)})
	}
	return line
}

func withSiteLink(text, path string) string {
	common.OptionMapRWMutex.RLock()
	address := common.OptionMap["ServerAddress"]
	common.OptionMapRWMutex.RUnlock()
	base, err := url.Parse(strings.TrimSpace(address))
	if err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return text
	}
	link := strings.TrimRight(base.String(), "/") + "/" + path
	if utf8.RuneCountInString(text)+utf8.RuneCountInString(link)+2 > qqTextLimit {
		return text
	}
	return text + "\n\n" + link
}
