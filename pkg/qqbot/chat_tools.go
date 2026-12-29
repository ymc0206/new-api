package qqbot

import (
	"context"
	"regexp"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
)

type chatTool struct {
	name, command, argument, description string
}

// No handler accepts a URL, query, account ID, QQ identity or arbitrary command.
var chatTools = []chatTool{
	{"lookup_error", "diagnose", "", "重新核对提问者在本群最近主动提供的本站请求 ID。没有提供时请提示发送「查错 请求ID」。"},
	{"group_status", "status", "group", "查询指定公开分组及组内各模型的近 30 分钟可用率、本小时平均延迟和缓存命中率。"},
	{"all_groups_status", "status", "", "用户要查看有哪些分组、哪些分组能用或比较各分组时，查询公开分组近 30 分钟可用率、本小时平均延迟和缓存命中率。"},
	{"model_groups_status", "status", "model", "按用户给出的模型名或版本简称比较各公开分组近 30 分钟可用率、本小时平均延迟和缓存命中率。询问某个模型在哪个分组最稳定时用此工具。"},
}

var metricName = regexp.MustCompile(`^[\p{L}\p{N}._/+:()（）@ -]{1,128}$`)

func publicMetricName(name string) bool {
	return metricName.MatchString(name) && strings.TrimSpace(name) == name && safeChatText(name) && !requestVolume.MatchString(name)
}

func (b *Bot) toolDefinitions() []map[string]any {
	var tools []map[string]any
	for _, tool := range chatTools {
		if !b.commandEnabled(false, tool.command) {
			continue
		}
		properties := map[string]any{}
		required := []string{}
		if tool.argument != "" {
			properties[tool.argument] = map[string]string{"type": "string"}
			required = append(required, tool.argument)
		}
		schema := map[string]any{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
		def := map[string]any{"name": tool.name, "description": tool.description}
		switch b.chatProtocol {
		case ChatProtocolMessages:
			def["input_schema"] = schema
		case ChatProtocolResponses:
			def["type"] = "function"
			def["parameters"] = schema
		default:
			def["parameters"] = schema
			def = map[string]any{"type": "function", "function": def}
		}
		tools = append(tools, def)
	}
	return tools
}

type chatToolCall struct {
	name string
	args string
}

// A model response is untrusted. Validate again at execution, then return a
// locally formatted result directly to QQ. Never dispatch model text as a command.
func (b *Bot) executeChatTool(ctx context.Context, event groupMessage, call chatToolCall) (botMessage, error) {
	if !b.canChat(event) {
		return botMessage{}, errUnsupportedQuestion
	}
	idx := slices.IndexFunc(chatTools, func(t chatTool) bool { return t.name == call.name })
	if idx < 0 || len(call.args) > 1024 {
		return botMessage{}, errUnsupportedQuestion
	}
	tool := chatTools[idx]
	if !b.commandEnabled(false, tool.command) {
		return botMessage{}, errUnsupportedQuestion
	}
	var args map[string]string
	if common.UnmarshalJsonStr(call.args, &args) != nil || args == nil {
		return botMessage{}, errUnsupportedQuestion
	}
	value := args[tool.argument]
	if tool.argument == "" {
		if len(args) != 0 {
			return botMessage{}, errUnsupportedQuestion
		}
	} else if len(args) != 1 || !publicMetricName(value) {
		return botMessage{}, errUnsupportedQuestion
	}
	switch call.name {
	case "lookup_error":
		id := b.conversation(event).request
		if id == "" {
			return groupAnswer(botText(i18n.MsgQQBotDiagnoseUsage)), nil
		}
		return groupAnswer(b.diagnose(event, id)), nil
	case "group_status", "all_groups_status", "model_groups_status":
		var catalog sitePricing
		if failure := b.publicSiteResponse(ctx, "/api/pricing", &catalog); failure != "" {
			return groupAnswer(botText(failure)), nil
		}
		if !catalog.Success {
			return groupAnswer(botText(i18n.MsgQQBotSiteQueryUnavailable)), nil
		}
		if call.name == "model_groups_status" {
			return b.modelStatus(ctx, catalog, catalog.statusModels(value), 1), nil
		}
		// A tool argument cannot select groups outside the current guest catalog.
		_, public := catalog.GroupRatios[value]
		if len(catalog.GroupRatios) == 0 || value == "all" || value != "" && !public {
			return groupAnswer(botText(i18n.MsgQQBotNoChannelSamples)), nil
		}
		return b.groupStatus(ctx, catalog, catalog.statusGroups(), value, 1), nil
	default:
		return botMessage{}, errUnsupportedQuestion
	}
}
