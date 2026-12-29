package qqbot

import (
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
)

const statusMetric = `(?:分[组組]|[状狀][态態]|可用率|可用性|成功率|延[迟遲]|缓存(?:命中)?率?|快取命中率)`

// These patterns route questions and keep common secrets out of chat.
// Authorization is independent of the text and of any model response.
var (
	requestVolume = regexp.MustCompile(`(?i)(?:调用|調用|呼叫|請求|请求|访问|訪問)\s*(?:的|了|过|過|成功|失败|失敗|总|總|共|一共|累计|累計|约|为|為|有|是|:|：|\s)*(?:次数|次數|量|数(?:量|是多少|有多少|[？?为是：:0-9\s]|$)|數(?:量|是多少|有多少|[？?為是：:0-9\s]|$)|(?:多少|几|幾|[0-9,.]+[万萬千億亿]?)\s*(?:次|条|條|笔|筆|个|個))` +
		`|(?:(?:多少|几|幾)\s*[次条條笔筆个個]?|[0-9,.]+[万萬千億亿]?\s*[次条條笔筆个個])\s*(?:API\s*)?(?:请求|請求|调用|調用|呼叫|访问|訪問)` +
		`|\b(?:requests?[_ -]?count|calls?[_ -]?count|total[_ -]?(?:requests|calls)|(?:how many|number of|[0-9,.]+) (?:api )?(?:requests|calls))\b`)
	chatAddressRequest   = regexp.MustCompile(`(?i)(?:给我|給我|发我|發我|发个|發個|^求|提供|告诉|告訴|找|想要|哪|什么|什麼).{0,10}(?:网址|網址|链接|連結|官网|官網|地址|入口|url)|(?:网址|網址|链接|連結|官网|官網|地址|入口|base[_ -]?url)\s*(?:是什么|是什麼|在哪里|在哪裡|怎么填|怎麼填|多少|哪|发|發|给|給|[?？]|$)|\b(?:what|where|give|send|share).{0,20}\b(?:url|link|endpoint|website)\b`)
	chatPageLink         = regexp.MustCompile(`(?i)(?:https?://|www\.)[^\s，。；、！？）】」<>]+|\byunmian\.tech\b[^\s，。；、！？）】」<>]*`)
	userStatistics       = regexp.MustCompile(`(?i)(多少|几|幾|總計|总计)\s*(个|個|名|位)?\s*(注册|註冊|活跃|活躍|在线|線上)?\s*(用户|用戶|使用者|帳號|账号)|(用户|用戶|使用者|账号|帳號)\s*(总数|總數|数|數|人数|人數|统计|統計|有多少|共多少)|(全站|本站|网站|站点|站上|站里|平台注册).{0,8}(多少人|几人|人数|人數)|\b(how many (registered |active )?users|user (count|statistics)|number of users)\b`)
	sensitiveQuestion    = regexp.MustCompile(`(?i)((全站|所有|其他|其它)(用户|用戶|使用者)|(用户|用戶|使用者)(列表|清单|清單)|(别人|別人|他人)的?(日志|日誌|记录|紀錄|请求|請求|余额|餘額)|系统设置|系统配置|后台配置|后台设置|后台数据|系統設定|後台設定|資料庫|数据库|环境变量|管理员密钥|渠道密钥|系统提示词|系统指令|系統提示詞|all users|list users|system (settings|config|prompt)|/api/(option|user|log)|执行命令)`)
	credentialText       = regexp.MustCompile(`(?i)(sk-[a-z0-9_-]{10,}|bearer\s+\S+|authorization\s*[:=]|(api[_ -]?key|token|password|appsecret|cookie|密钥|密码)["']?\s*[:=：]\s*\S+|[a-z0-9_-]{43,})`)
	requestID            = regexp.MustCompile(`\b[0-9]{23}[A-Za-z0-9]{16}\b`)
	httpError            = regexp.MustCompile(`\b[45][0-9]{2}\b`)
	errorQuestion        = regexp.MustCompile(`(?i)(报错|报錯|错误|錯誤|查错|查錯|请求失败|请求[ _-]?(id|编号)|request[ _-]?id|status_code|error_code|http\s*[45][0-9]{2})`)
	networkError         = regexp.MustCompile(`(?i)(connection\s+(failed|refused|reset)|error\s+sending\s+request|waiting\s+for\s+network|network\s+error|failed\s+to\s+fetch|连接失败|連線失敗|网络异常|網路異常|网络错误|網路錯誤)`)
	timeoutError         = regexp.MustCompile(`(?i)(request\s+timed?\s*out|deadline exceeded|请求超时|請求逾時)`)
	statusQuestion       = regexp.MustCompile(`(?i)(稳定|穩定|可用率|可用度|可用性|可用吗|状态|狀態|延迟|延遲|缓存|快取|成功率|availability|latency|cache hit|group status)`)
	routeQuestion        = regexp.MustCompile(`(?i)(线路|線路|分组|分組|官\s*(方\s*)?(api\s*)?key|倍率|原厂|原廠|支持多少.*模型|official api key)`)
	chatThanks           = regexp.MustCompile(`(?i)^(?:好[的嘞]?[，, ]*)?(?:谢谢[你啦啊]?|謝謝[你啦啊]?|多谢|多謝|感谢|感謝|thanks|thank you)[！!～~。]*$`)
	chatFollowup         = regexp.MustCompile(`^(那|还是|還是|刚才|剛才|刚刚|刚说|刚试|上面|接着|接著|然后|然後|依然|也不行|仍然|试过|試過)`)
	chatCapabilities     = regexp.MustCompile(`^(?:(?:请问|請問)?(?:你|您|机器人|機器人)?(?:都|还|還|现在|現在)?(?:可以|能|会|會)(?:帮我|幫我)?(?:干|幹|做|查|提供|帮|幫)(?:些|点|點)?(?:什么|什麼|啥)(?:事|忙|功能)?|(?:你|您|机器人|機器人)?(?:都)?(?:有|支持|提供)(?:哪些|什么|什麼|啥)(?:功能|指令|命令|服务|服務)|功能介绍|功能介紹|功能列表|指令列表)(?:呀|啊|呢|吗|嗎)?[？?！!。～~]*$`)
	chatDeliveryQuestion = regexp.MustCompile(`^(?:你|我|机器人|機器人)?(?:刚才|剛才|刚刚|剛剛|上次)?(?:你)?(?:怎么|怎麼|为什么|為什麼|为啥|咋)?(?:你|我)?(?:一直|都|还|還|又)?(?:[没沒]有?|不)(?:回[复覆應应]?|理|说话|說話|吭声|反[应應]|收到)(?:我|消息|訊息|我的消息|你的回复|你的回覆|分组状态)?(?:了|呀|啊|呢|吗|嗎|啦)*[？?！!。～~]*$`)
	// A named target changes "状态是什么" from a definition to a live lookup.
	statusExplanation = regexp.MustCompile(`(?:^(?:请问|請問)?\s*(?:(?:什么是|什麼是|啥是)\s*` + statusMetric + `|` + statusMetric + `\s*是(?:什么|什麼|啥))` +
		`|` + statusMetric + `\s*(?:是?(?:什么|什麼|啥)意思|怎么(?:看|算|计算|理解|查)(?:的)?|如何(?:计算|理解|查询)|代表什么))(?:呢|啊|呀)?[？?！!。～~]*$`)
	statusRetry     = regexp.MustCompile(`^(?:请|請)?(?:帮我|幫我)?(?:再|重新|重)(?:查|发|發|看|试|試)(?:一下|一次|下|一遍|遍)?(?:吧|呢|啊|呀)?$`)
	chatGreeting    = regexp.MustCompile(`(?i)^(你好[呀啊]?|您好|哈[喽囉啰]|嗨|在[吗嗎嘛]|在不在|hi|hello|hey)[！!？?～~。]*$`)
	commandQuestion = regexp.MustCompile(`([?？]$|怎么|怎麼|如何|为什么|為什麼|为啥|哪[个個些]|[吗嗎呢]$)`)
)

var (
	statusOverview   = regexp.MustCompile(`^(?:目前|现在|当前)?(?:全部|所有|各个|各)?(?:(?:有?哪些)?分[组組](?:的?[状狀][态態]|列表|有哪些|(?:现在|目前)?(?:还|還)?(?:能用|可用|正常|稳定|穩定))?|[状狀][态態])(?:怎么样|怎麼樣|如何|是什么|是什麼|是啥|呢)?$`)
	statusIntro      = regexp.MustCompile(`^(?:请|請)?(?:帮我|幫我|给我|給我)?(?:查一下|查下|看看|看一下|看下|查查|查询|查詢|那)\s*`)
	statusEnding     = regexp.MustCompile(`\s*(?:的|现在|目前)?(?:分组状态|分組狀態|有哪些分组|有哪些分組|在哪些分组|哪些分组能用|分组|分組|状态|狀態|延迟|延遲|缓存率?|快取|可用率|可用性|成功率|还能用吗|能用吗|可用吗|正常吗|怎么样|怎麼樣|如何|呢)(?:怎么样|怎麼樣|如何|是什么|是什麼|是啥|多少|呢)?$`)
	asksForModel     = regexp.MustCompile(`(?:模型|型号|版本|分组|分組).{0,18}[？?]$`)
	statusIdentifier = regexp.MustCompile(`(?i)^[a-z][a-z0-9._/+-]*(?: +[a-z0-9._+-]+){0,3}$`)
)

// Resolve short, unambiguous requests locally. Leave open questions, errors
// and screenshots to chat, which has the same read-only status tools.
func (b *Bot) replyShortStatus(ctx context.Context, event groupMessage, text, command string) bool {
	switch command {
	case "", "route", "status", "group-health":
	default:
		return false
	}
	if httpError.MatchString(text) || errorQuestion.MatchString(text) || networkError.MatchString(text) || timeoutError.MatchString(text) {
		return false
	}
	query := strings.TrimSpace(strings.TrimRight(text, "？?！!。～~"))
	retry := statusRetry.MatchString(query)
	turnPage := query == "下一页" || query == "下一頁" || query == "上一页" || query == "上一頁"
	query = statusIntro.ReplaceAllString(query, "")
	if statusOverview.MatchString(strings.Join(strings.Fields(query), "")) {
		if !b.commandEnabled(false, "status") {
			return true
		}
		return b.replyChannelStatus(ctx, event, "status", "")
	}
	if command != "" {
		return false
	}

	target := strings.TrimSpace(statusEnding.ReplaceAllString(query, ""))
	subject := statusSubject{}
	history := b.conversation(event)
	if turns := history.turns; len(turns) > 0 {
		last := turns[len(turns)-1]
		subject = last.subject
		// A bare model ID may answer a troubleshooting question.
		if !retry && !turnPage && target == text && len(subject.choices) == 0 && asksForModel.MatchString(last.answer) && b.commandEnabled(false, "status") {
			return false
		}
	}
	if retry || turnPage {
		if history.lastLookup {
			return false
		}
		if retry && history.failedStatus != nil {
			subject = *history.failedStatus
		}
		if !subject.overview && subject.group == "" && subject.model == "" {
			return false
		}
		if !b.commandEnabled(false, "status") {
			return true
		}
		name, cmd := subject.group, "group-health"
		if subject.model != "" {
			name, cmd = subject.model, "model-health"
		}
		if turnPage {
			if strings.HasPrefix(query, "下") {
				subject.page++
			} else {
				subject.page = max(1, subject.page-1)
			}
		}
		if subject.overview {
			return b.replyChannelStatus(ctx, event, "overview-page", strconv.Itoa(subject.page))
		}
		if subject.page > 1 {
			name += " " + strconv.Itoa(subject.page)
		}
		return b.replyChannelStatus(ctx, event, cmd, name)
	}
	if len(subject.choices) > 0 {
		index, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(query, "第"), "个"))
		if err == nil && index >= 1 && index <= len(subject.choices) {
			if !b.commandEnabled(false, "status") {
				return true
			}
			return b.replyChannelStatus(ctx, event, "model-health", subject.choices[index-1])
		}
	}
	if target == "" && query != "" && !history.lastLookup {
		if !b.commandEnabled(false, "status") {
			return true
		}
		if subject.overview {
			return b.replyChannelStatus(ctx, event, "status", "")
		}
		if subject.model != "" {
			return b.replyChannelStatus(ctx, event, "model-health", subject.model)
		}
		if subject.group != "" {
			return b.replyChannelStatus(ctx, event, "group-health", subject.group)
		}
		return false
	}
	if !statusIdentifier.MatchString(target) && (target == query || !publicMetricName(target)) {
		return false
	}
	if !b.commandEnabled(false, "status") {
		return modelVersion.MatchString(target) || target != query
	}
	return b.replyChannelStatus(ctx, event, "conversation", target)
}

func supportQuestion(text string) (string, string) {
	switch {
	case requestID.MatchString(text), httpError.MatchString(text), networkError.MatchString(text), timeoutError.MatchString(text):
		return "diagnose", text
	case errorQuestion.MatchString(text):
		// Respect the diagnosis switch even when only chat can answer.
		return "diagnose", ""
	case routeQuestion.MatchString(text):
		return "route", text
	}
	return "", ""
}

// publicRoute can only quote the guest-facing catalog. A group name alone
// does not establish the origin of its credentials.
func (b *Bot) publicRoute(ctx context.Context, question string) string {
	if question == "" {
		return botText(i18n.MsgQQBotRouteMissing)
	}
	var catalog sitePricing
	if failure := b.publicSiteResponse(ctx, "/api/pricing", &catalog); failure != "" {
		return botText(failure)
	}
	if !catalog.Success {
		return botText(i18n.MsgQQBotSiteQueryUnavailable)
	}
	return catalog.groupDescription(question)
}

func (catalog sitePricing) groupDescription(question string) string {
	var group string
	query := strings.ToLower(question)
	for name := range catalog.GroupRatios {
		if len(name) > len(group) && strings.Contains(query, strings.ToLower(name)) {
			group = name
		}
	}
	if group == "" || credentialText.MatchString(group) {
		return botText(i18n.MsgQQBotRouteMissing)
	}
	models := make(map[string]struct{})
	for _, item := range catalog.Data {
		if item.Name != "" && (slices.Contains(item.Groups, group) || slices.Contains(item.Groups, "all")) {
			models[item.Name] = struct{}{}
		}
	}
	summary := botText(i18n.MsgQQBotRouteSummary, map[string]any{
		"Name": qqLabel(group), "Count": len(models),
		"Ratio": strconv.FormatFloat(catalog.GroupRatios[group], 'f', -1, 64),
	})
	desc := strings.TrimSpace(catalog.UsableGroups[group].Description)
	if desc == "" || credentialText.MatchString(desc) || common.MaskSensitiveInfo(desc) != desc {
		return summary + "\n" + botText(i18n.MsgQQBotRouteUnknown)
	}
	return summary + "\n" + botText(i18n.MsgQQBotRouteDescription, map[string]any{"Description": qqLabel(desc)})
}

func generalErrorAdvice(text string) string {
	header := botText(i18n.MsgQQBotDiagnoseGeneral) + "\n"
	codes := httpError.FindAllString(text, 2)
	switch {
	case len(codes) == 1:
		status, _ := strconv.Atoi(codes[0])
		return header + "HTTP " + codes[0] + " · " + botText(errorAdvice(status, ""))
	case networkError.MatchString(text):
		return header + botText(i18n.MsgQQBotDiagnoseNetwork)
	case timeoutError.MatchString(text):
		return header + botText(i18n.MsgQQBotDiagnoseTimeout)
	}
	return ""
}

// Only the signed group identity can select the account. Never pass the
// question, request ID, log or its free-form fields to a model.
func (b *Bot) diagnose(event groupMessage, question string) string {
	ids := requestID.FindAllString(question, 2)
	if len(ids) == 0 {
		if advice := generalErrorAdvice(question); advice != "" {
			return advice
		}
		return botText(i18n.MsgQQBotDiagnoseUsage)
	}
	if len(ids) != 1 {
		return botText(i18n.MsgQQBotDiagnoseUsage)
	}
	missing := botText(i18n.MsgQQBotDiagnoseMissing)
	if _, allowed := b.groups[event.GroupID]; !allowed || event.Private || event.Author.OpenID == "" {
		return missing
	}
	user, err := model.GetQQBotGroupUser(b.appID, event.GroupID, event.Author.OpenID)
	if err != nil || user.Id <= 0 || user.Status != common.UserStatusEnabled || user.TeamID != 0 {
		return missing
	}
	now := b.now().Unix()
	logs, _, err := model.GetUserLogs(user.Id, model.LogFilter{
		Type: model.LogTypeError, RequestId: ids[0], StartTimestamp: now - 86400, EndTimestamp: now,
	}, 0, 1)
	if err != nil || len(logs) != 1 || logs[0].RequestId != ids[0] || logs[0].UserId != user.Id || logs[0].Type != model.LogTypeError {
		return missing
	}
	var detail struct {
		Visible *bool  `json:"user_visible"`
		Status  int    `json:"status_code"`
		Code    string `json:"error_code"`
	}
	if common.UnmarshalJsonStr(logs[0].Other, &detail) != nil || (detail.Visible != nil && !*detail.Visible) {
		return missing
	}
	title := botText(i18n.MsgQQBotDiagnoseFound)
	if detail.Status >= 400 && detail.Status <= 599 {
		title += " · HTTP " + strconv.Itoa(detail.Status)
	}
	return title + "\n" + botText(errorAdvice(detail.Status, detail.Code))
}

func errorAdvice(status int, code string) string {
	switch code {
	case "context_length_exceeded", "request_too_large":
		return i18n.MsgQQBotDiagnoseSize
	case "model_not_found":
		return i18n.MsgQQBotDiagnoseModel
	case "rate_limit_exceeded":
		return i18n.MsgQQBotDiagnoseLimit
	}
	switch status {
	case 400, 415, 422:
		return i18n.MsgQQBotDiagnoseFormat
	case 401, 403:
		return i18n.MsgQQBotDiagnoseAuth
	case 404:
		return i18n.MsgQQBotDiagnoseModel
	case 408, 504:
		return i18n.MsgQQBotDiagnoseTimeout
	case 413:
		return i18n.MsgQQBotDiagnoseSize
	case 429:
		return i18n.MsgQQBotDiagnoseLimit
	}
	if status >= 500 && status <= 599 {
		return i18n.MsgQQBotDiagnoseBusy
	}
	return i18n.MsgQQBotDiagnoseUnknown
}
