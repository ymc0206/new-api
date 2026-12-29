package qqbot

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/i18n"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
)

var (
	modelSeparator = regexp.MustCompile(`[ ._-]+`)
	modelVersion   = regexp.MustCompile(`(?i)[a-z][ ._-]*[0-9]`)
	joinedVersion  = regexp.MustCompile(`([a-z])([0-9])`)
)

func modelSpelling(name string) string {
	name = modelSeparator.ReplaceAllString(strings.ToLower(name), "-")
	return joinedVersion.ReplaceAllString(name, "${1}-${2}")
}

// An exact ID wins over a display spelling and a version prefix. Match
// whole segments so "gpt-6.3" never selects "gpt-6.30".
func (catalog sitePricing) statusModels(input string) []string {
	if !publicMetricName(input) {
		return nil
	}
	key := modelSpelling(input)
	allowPrefix := modelVersion.MatchString(input)
	var matches, variants []string
	for _, item := range catalog.Data {
		if item.Name == input {
			return []string{input}
		}
		name := modelSpelling(item.Name)
		if name != key && (!allowPrefix || !strings.HasPrefix(name, key+"-")) {
			continue
		}
		if !publicMetricName(item.Name) {
			continue
		}
		visible := slices.ContainsFunc(item.Groups, func(group string) bool {
			_, ok := catalog.GroupRatios[group]
			return group == "all" || ok && publicMetricName(group)
		})
		if !visible {
			continue
		}
		if name == key {
			matches = append(matches, item.Name)
		} else {
			variants = append(variants, item.Name)
		}
	}
	if len(matches) == 0 {
		matches = variants
	}
	slices.Sort(matches)
	return slices.Compact(matches)
}

func (b *Bot) modelStatus(ctx context.Context, catalog sitePricing, matches []string, page int) botMessage {
	if len(matches) > 1 {
		choices := matches[:min(len(matches), siteResultLimit)]
		lines := []string{botText(i18n.MsgQQBotChooseModel)}
		for i, name := range choices {
			lines = append(lines, strconv.Itoa(i+1)+". "+name)
		}
		if len(matches) > len(choices) {
			lines = append(lines, botText(i18n.MsgQQBotModelOverflow, map[string]any{"Count": len(matches) - len(choices)}))
		}
		msg := groupAnswer(strings.Join(lines, "\n"))
		msg.turn.subject.choices = slices.Clone(choices)
		return msg
	}
	if len(matches) == 0 {
		return groupAnswer(botText(i18n.MsgQQBotNoModels))
	}
	model := matches[0]
	enabled := make(map[string]bool)
	for _, item := range catalog.Data {
		if item.Name == model {
			for _, group := range item.Groups {
				enabled[group] = true
			}
		}
	}
	var groups []string
	for name := range catalog.GroupRatios {
		if name != "all" && (enabled["all"] || enabled[name]) && publicMetricName(name) {
			groups = append(groups, name)
		}
	}
	if len(groups) == 0 {
		return groupAnswer(botText(i18n.MsgQQBotNoModels))
	}
	pages := (len(groups) + statusRowsPerPage - 1) / statusRowsPerPage
	if page < 1 || page > pages {
		return groupAnswer(botText(i18n.MsgQQBotModelPageMissing, map[string]any{"Pages": pages}))
	}

	ctx = context.WithValue(ctx, statusSelectionKey{}, statusSelection{model: model, names: groups})
	var status struct {
		Success bool
		Groups  map[string]perfmetrics.AvailabilitySummary
	}
	if failure := b.publicSiteResponse(ctx, botStatusPath, &status); failure != "" {
		return groupAnswer(botText(failure))
	}
	if !status.Success {
		return groupAnswer(botText(i18n.MsgQQBotSiteQueryUnavailable))
	}
	hourly, err := b.queryHealth(ctx, groups, model)
	if err != nil {
		hourly = nil
	}

	// Rank only the selected model's recent results. Missing observations
	// sort after measured values, including a measured 0% availability.
	slices.SortFunc(groups, func(a, b string) int {
		left, right := status.Groups[a], status.Groups[b]
		if left.HasData != right.HasData {
			if left.HasData {
				return -1
			}
			return 1
		}
		if left.SuccessRate != right.SuccessRate {
			return cmp.Compare(right.SuccessRate, left.SuccessRate)
		}
		x, xok := hourly[a]
		y, yok := hourly[b]
		if xok != yok {
			if xok {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(x.LatencyMs, y.LatencyMs), strings.Compare(a, b))
	})
	first := groups[0]
	caption := qqLabel(model) + " · " + botText(i18n.MsgQQBotStatusWindow)
	switch {
	case len(groups) == 1:
		caption = botText(i18n.MsgQQBotModelSingleGroup, map[string]any{"Model": qqLabel(model), "Group": qqLabel(first)})
		if !status.Groups[first].HasData {
			caption += " · " + botText(i18n.MsgQQBotStatusWindow) + " · " + botText(i18n.MsgQQBotNoChannelSamples)
		}
	case !status.Groups[first].HasData:
		caption += " · " + botText(i18n.MsgQQBotNoChannelSamples)
	case status.Groups[groups[1]].HasData && status.Groups[first].SuccessRate > status.Groups[groups[1]].SuccessRate:
		caption += " · " + botText(i18n.MsgQQBotModelTopGroup, map[string]any{"Group": qqLabel(first), "Rate": strconv.FormatFloat(status.Groups[first].SuccessRate, 'f', 1, 64)})
	}
	if pages > 1 {
		caption += " · " + strconv.Itoa(page) + "/" + strconv.Itoa(pages)
		if page < pages {
			caption += "\n" + botText(i18n.MsgQQBotModelNextPage, map[string]any{"Model": model, "Page": page + 1})
		}
	}
	start := (page - 1) * statusRowsPerPage
	lines := []string{caption}
	var rows []statusGroup
	for _, name := range groups[start:min(start+statusRowsPerPage, len(groups))] {
		row := statusRow(name, status.Groups[name], hourly)
		rows = append(rows, row)
		lines = append(lines, row.summary())
	}
	msg := groupAnswer(strings.Join(lines, "\n"))
	msg.turn = chatTurn{question: "模型状态 " + model, answer: caption, subject: statusSubject{model: model, page: page}}
	if len(groups) == 1 {
		row := rows[0]
		row.detail = botText(i18n.MsgQQBotTargetGroup, map[string]any{"Group": first})
		row.name = model
		msg.image, err = renderGroupStatusCard(b.now(), row, row.latency)
	} else {
		msg.image, err = renderStatusCard(b.now(), rows, nil, model)
	}
	if err != nil {
		msg.image = nil
	}
	msg.filename, msg.caption = "status.png", caption
	return msg
}
