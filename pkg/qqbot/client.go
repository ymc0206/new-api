package qqbot

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
)

var errResponseUnknown = errors.New("could not reach the server")

// QQ's free-form error message may echo user input. Only retain diagnostic fields.
type qqAPIError struct {
	status  int
	Code    int    `json:"code"`
	ErrCode int    `json:"err_code"`
	TraceID string `json:"trace_id"`
}

var qqTraceID = regexp.MustCompile(`^[a-fA-F0-9]{32}$`)

func (e *qqAPIError) Error() string {
	detail := fmt.Sprintf("HTTP %d", e.status)
	if e.ErrCode != 0 || e.Code != 0 {
		detail += fmt.Sprintf(" err_code=%d code=%d", e.ErrCode, e.Code)
	}
	if qqTraceID.MatchString(e.TraceID) {
		detail += " trace_id=" + e.TraceID
	}
	return detail
}

// QQ API call guide: only change format for media, Markdown or keyboard
// failures. Expired replies, moderation and rate limits apply to text too.
func (e *qqAPIError) richFormatRejected() bool {
	code := cmp.Or(e.ErrCode, e.Code)
	if code < 10000000 {
		// Legacy responses often have no business code.
		return e.status == http.StatusBadRequest || e.status == http.StatusForbidden || e.status < 300
	}
	switch code {
	case 40034001, 40034002, 40034003, 40034004, 40034023, 40034032, 40034033, 40034141, 40083001, 40083002:
		return true
	case 40034029, 40034124, 40034125, 40034127:
		return true
	}
	return code >= 40034007 && code <= 40034013
}

func postJSON(ctx context.Context, client *http.Client, endpoint string, headers map[string]string, payload, result any) (int, error) {
	data, err := common.Marshal(payload)
	if err != nil {
		return 0, errors.New("could not encode request")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return 0, errors.New("could not create request")
	}
	req.Header.Set("Content-Type", "application/json")
	for name, value := range headers {
		if value != "" {
			req.Header.Set(name, value)
		}
	}
	resp, err := client.Do(req)
	if err != nil {
		if op, ok := errors.AsType[*net.OpError](err); ok && op.Op == "dial" {
			return 0, errors.New("could not connect to the server")
		}
		return 0, errResponseUnknown
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if strings.HasPrefix(headers["Authorization"], "QQBot ") {
			var failure qqAPIError
			_ = decodeJSONResponse(resp.Body, &failure, 16<<10)
			failure.status = resp.StatusCode
			if !qqTraceID.MatchString(failure.TraceID) {
				failure.TraceID = resp.Header.Get("X-Tps-trace-ID")
			}
			return resp.StatusCode, &failure
		}
		return resp.StatusCode, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return resp.StatusCode, decodeJSONResponse(resp.Body, result, maxJSONResponse)
}

func decodeJSONResponse(body io.Reader, result any, maxBytes int) error {
	raw, err := io.ReadAll(io.LimitReader(body, int64(maxBytes)+1))
	if err != nil || len(raw) > maxBytes || common.Unmarshal(raw, result) != nil {
		return errors.New("invalid or oversized JSON response")
	}
	return nil
}

func (b *Bot) token(ctx context.Context) (string, error) {
	select {
	case b.tokenGate <- struct{}{}:
		defer func() { <-b.tokenGate }()
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if b.now().Before(b.tokenExpires) {
		return b.accessToken, nil
	}
	var result struct {
		Token     string            `json:"access_token"`
		ExpiresIn common.RawMessage `json:"expires_in"`
		Code      int               `json:"code"`
	}
	_, err := postJSON(ctx, b.qqClient, b.qqAPI+"/app/getAppAccessToken", nil, map[string]string{
		"appId": b.appID, "clientSecret": b.appSecret,
	}, &result)
	if err != nil {
		return "", fmt.Errorf("QQ access token request: %w", err)
	}
	if result.Code != 0 {
		return "", fmt.Errorf("QQ access token request returned code %d", result.Code)
	}
	expires, err := strconv.ParseInt(strings.Trim(string(result.ExpiresIn), "\""), 10, 64)
	if err != nil || expires <= 0 || result.Token == "" {
		return "", errors.New("QQ returned an invalid access token response")
	}
	expires = min(expires, 7200)
	b.accessToken = result.Token
	b.tokenExpires = b.now().Add(time.Duration(expires-min(55, expires/2)) * time.Second)
	return b.accessToken, nil
}

// A rich message always carries a plain alternative for QQ clients or
// groups where the requested message type is unavailable.
type botMessage struct {
	turn              chatTurn
	text, markdown    string
	keyboard          []map[string]any
	filename, caption string
	image             []byte
}

var (
	blankReplyLines = regexp.MustCompile(`\n(?:[ \t\r]*\n)+`)
	qqInteraction   = regexp.MustCompile(`(?i)<\s*/?\s*(?:qqbot-|@)[^>]*>|@everyone\b`)
)

func compactGroupReply(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = qqInteraction.ReplaceAllString(text, "")
	return strings.TrimSpace(blankReplyLines.ReplaceAllString(text, "\n"))
}

// Only the bot constructs QQ markup. Model output and public labels are
// ordinary text, even when they contain QQ interaction tags.
func groupAnswer(text string) botMessage {
	text = compactGroupReply(text)
	msg := botMessage{text: text}
	if !strings.Contains(text, "\n") {
		return msg
	}
	var body, links []string
	for line := range strings.SplitSeq(text, "\n") {
		if strings.HasPrefix(line, "https://") && !strings.ContainsAny(line, " \t<>") {
			links = append(links, line)
			continue
		}
		body = append(body, line)
	}
	msg.text = strings.Join(append(body, links...), "\n")
	var md []string
	for i, line := range body {
		line = markdownEscape.Replace(line)
		line = strings.ReplaceAll(strings.ReplaceAll(line, "<", "＜"), ">", "＞")
		switch {
		case i == 0:
			md = append(md, "**"+line+"**")
		case strings.HasPrefix(line, "• "):
			md = append(md, "- "+strings.TrimPrefix(line, "• "))
		default:
			md = append(md, "> "+line)
		}
	}
	msg.markdown = strings.Join(append(md, links...), "\n")
	return msg
}

func (b *Bot) sendMessage(ctx context.Context, event groupMessage, msg botMessage) error {
	path := "/v2/groups/" + event.GroupID + "/messages"
	if event.Private {
		path = "/v2/users/" + event.Author.UserOpenID + "/messages"
	} else if event.ID != "" {
		// QQ handles passive text/media mentions. Only Markdown supports
		// explicitly tagging the member from the signed group callback.
		msg.text = compactGroupReply(msg.text)
		msg.caption = compactGroupReply(msg.caption)
		msg.markdown = compactGroupReply(msg.markdown)
		if msg.markdown != "" && groupOpenID.MatchString(event.Author.OpenID) {
			msg.markdown = `<qqbot-at-user id="` + event.Author.OpenID + `" />` + "\n" + msg.markdown
		}
		if msg.caption != "" {
			msg.caption = "\n" + msg.caption
		}
	}
	var payload map[string]any
	if len(msg.image) > 0 && !event.Private {
		info, err := b.uploadGroupImage(ctx, event.GroupID, msg.filename, msg.image)
		if err != nil {
			logger.LogWarn(ctx, common.LogText("QQ bot image upload failed: %v", err))
		} else {
			payload = map[string]any{"msg_type": 7, "media": map[string]string{"file_info": info}}
			if msg.caption != "" {
				payload["content"] = msg.caption
			}
		}
	}
	if payload == nil && msg.markdown != "" && utf8.RuneCountInString(msg.markdown) <= qqTextLimit {
		payload = map[string]any{"msg_type": 2, "markdown": map[string]string{"content": msg.markdown}}
		if len(msg.keyboard) > 0 {
			payload["keyboard"] = map[string]any{"content": map[string]any{"rows": msg.keyboard}}
		}
	}
	if runes := []rune(msg.text); len(runes) > qqTextLimit {
		msg.text = string(runes[:qqTextLimit-1]) + "…"
	}
	plain := map[string]any{"msg_type": 0, "content": msg.text}
	if payload == nil {
		return b.sendQQMessage(ctx, path, plain, event)
	}
	err := b.sendQQMessage(ctx, path, payload, event)
	failure, ok := errors.AsType[*qqAPIError](err)
	if !ok || msg.text == "" || ctx.Err() != nil || failure.status == http.StatusTooManyRequests {
		return err
	}
	// Only retry a server failure when QQ can deduplicate by msg_id and
	// msg_seq. A gateway 5xx can arrive without a QQ error body.
	code := cmp.Or(failure.ErrCode, failure.Code)
	if code >= 50000000 && code < 60000000 || code == 0 && failure.status/100 == 5 {
		if event.Private || event.ID == "" {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second + rand.N(250*time.Millisecond)):
		}
	} else if !failure.richFormatRejected() {
		return err
	}
	logger.LogWarn(ctx, common.LogText("QQ bot message failed, sending plain text: %v", err))
	return b.sendQQMessage(ctx, path, plain, event)
}

var errQQUnconfirmed = errors.New("QQ delivery unconfirmed")

var markdownEscape = strings.NewReplacer(
	"\\", "\\\\", "*", "\\*", "_", "\\_", "[", "\\[", "]", "\\]", "~", "\\~", "`", "\\`",
)

// Keep names on a single line and prevent QQ tags from being interpreted.
func qqLabel(value string) string {
	value = strings.Join(strings.Fields(value), " ")
	value = strings.ReplaceAll(strings.ReplaceAll(value, "<", "＜"), ">", "＞")
	if utf8.RuneCountInString(value) > 96 {
		return string([]rune(value)[:95]) + "…"
	}
	return value
}

const qqTextLimit = 1800

type commandButton struct {
	label         string
	needsArgument bool
}

type menuCommand struct {
	name     string
	usageKey string
}

var accountMenu = []menuCommand{
	{"balance", i18n.MsgQQBotHelpBalance},
	{"checkin", i18n.MsgQQBotHelpCheckin},
	{"lottery", i18n.MsgQQBotHelpLottery},
}

func messageHeading(title string) string {
	return "## " + title
}

// Apply headings only to locally formatted receipts. Codes, instructions
// and free-form chat responses must stay directly copyable.
func accountReceipt(text string) botMessage {
	msg := botMessage{text: text}
	if rest, ok := strings.CutPrefix(text, "【"); ok {
		title, body, ok := strings.Cut(rest, "】")
		if ok {
			body = strings.TrimSpace(body)
			body = strings.ReplaceAll(strings.ReplaceAll(body, "<", "＜"), ">", "＞")
			msg.markdown = messageHeading(title) + "\n\n" + strings.ReplaceAll(markdownEscape.Replace(body), "\n", "\n\n> ")
		}
	}
	return msg
}

func (b *Bot) replyPrivateHelp(ctx context.Context, event groupMessage) {
	var items, lines []string
	if b.commandEnabled(true, "bind") {
		items = append(items, botText(i18n.MsgQQBotHelpBind))
	}
	for _, item := range accountMenu {
		if b.commandEnabled(true, item.name) {
			items = append(items, botText(item.usageKey))
		}
	}
	if len(items) > 0 {
		lines = append(lines, strings.Join(items, " · "))
	}
	if len(b.admissionGroups) != 0 && b.commandEnabled(true, "admission") {
		lines = append(lines, botText(i18n.MsgQQBotAdmissionHelp))
	}
	if len(lines) > 0 {
		title := botText(i18n.MsgQQBotPrivateMenu)
		b.replyMessage(ctx, event, botMessage{
			text:     "【" + title + "】" + "\n\n" + strings.Join(lines, "\n\n"),
			markdown: messageHeading(title) + "\n\n" + strings.Join(lines, "\n\n> "),
		})
	}
}

func (b *Bot) replyGroupHelp(ctx context.Context, event groupMessage) {
	title := botText(i18n.MsgQQBotHelp)
	var hints []string
	if b.gateway != nil && b.commandEnabled(false, "status") {
		if b.canChat(event) {
			hints = append(hints, botText(i18n.MsgQQBotHelpStatusChat))
		} else {
			hints = append(hints, botText(i18n.MsgQQBotHelpStatusExamples))
		}
	}
	if b.commandEnabled(false, "bind") {
		hints = append(hints, botText(i18n.MsgQQBotMenuBinding))
	}
	if b.chatModel != "" {
		hints = append(hints, botText(i18n.MsgQQBotHelpChat))
	}
	var sections [][]menuCommand
	if b.gateway != nil {
		sections = append(sections, []menuCommand{
			{"status", i18n.MsgQQBotHelpStatus},
			{"models", i18n.MsgQQBotHelpModels},
			{"price", i18n.MsgQQBotHelpPrice},
		}, []menuCommand{
			{"route", i18n.MsgQQBotHelpRoute},
			{"diagnose", i18n.MsgQQBotHelpDiagnose},
		})
	}
	sections = append(sections, accountMenu)
	var rows [][]commandButton
	lines := []string{"【" + title + "】"}
	for _, section := range sections {
		var buttons []commandButton
		var examples []string
		for _, item := range section {
			if !b.commandEnabled(false, item.name) {
				continue
			}
			usage := botText(item.usageKey)
			label, _, _ := strings.Cut(usage, " ")
			buttons = append(buttons, commandButton{label: label, needsArgument: item.name == "price" || item.name == "diagnose" || item.name == "route"})
			examples = append(examples, usage)
		}
		if len(buttons) > 0 {
			rows = append(rows, buttons)
			lines = append(lines, strings.Join(examples, " · "))
		}
	}
	markdown := messageHeading(title)
	if len(hints) > 0 {
		hint := strings.Join(hints, "\n")
		lines = append(lines, hint)
		markdown += "\n\n> " + strings.Join(hints, "\n\n> ")
	}
	if len(rows) == 0 {
		if len(hints) > 0 {
			b.replyMessage(ctx, event, botMessage{text: strings.Join(lines, "\n\n"), markdown: markdown})
		}
		return
	}
	b.replyWithCommands(ctx, event, strings.Join(lines, "\n\n"), markdown, rows)
}

func (b *Bot) replyWithCommands(ctx context.Context, event groupMessage, text, markdown string, rows [][]commandButton) {
	keyboard := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		buttons := make([]map[string]any, 0, len(row))
		for _, command := range row {
			data := command.label
			if command.needsArgument {
				data += " "
			}
			buttons = append(buttons, map[string]any{
				"id":          fmt.Sprintf("help-%d-%d", len(keyboard), len(buttons)),
				"render_data": map[string]any{"label": command.label, "style": 1},
				"action": map[string]any{
					"type": 2, "permission": map[string]int{"type": 2}, "data": data, "enter": !command.needsArgument,
				},
			})
		}
		keyboard = append(keyboard, map[string]any{"buttons": buttons})
	}

	b.replyMessage(ctx, event, botMessage{text: text, markdown: markdown, keyboard: keyboard})
}

func (b *Bot) uploadGroupImage(ctx context.Context, group, filename string, png []byte) (string, error) {
	file, err := b.postQQ(ctx, "/v2/groups/"+group+"/files", map[string]any{
		"file_type": 1, "file_name": filename, "srv_send_msg": false,
		"file_data": base64.StdEncoding.EncodeToString(png),
	})
	if err != nil {
		return "", err
	}
	if file.Info == "" {
		return "", errors.New("QQ did not accept the image")
	}
	return file.Info, nil
}

type qqResponse struct {
	qqAPIError
	ID   string `json:"id"`
	Info string `json:"file_info"`
}

const qqTokenExpired = 40011027

func (b *Bot) invalidateToken(ctx context.Context, token string) {
	select {
	case b.tokenGate <- struct{}{}:
		// A concurrent request may already have fetched the replacement.
		if b.accessToken == token {
			b.tokenExpires = time.Time{}
		}
		<-b.tokenGate
	case <-ctx.Done():
	}
}

// A rejected access token is safe to replace once. Never re-run the command
// or allocate a new QQ reply sequence while refreshing credentials.
func (b *Bot) postQQ(ctx context.Context, path string, payload map[string]any) (qqResponse, error) {
	for attempt := 0; ; attempt++ {
		var result qqResponse
		token, err := b.token(ctx)
		if err != nil {
			return result, err
		}
		status, err := postJSON(ctx, b.qqClient, b.qqAPI+path, map[string]string{"Authorization": "QQBot " + token}, payload, &result)
		result.status = status
		if failure, ok := errors.AsType[*qqAPIError](err); ok {
			result.qqAPIError = *failure
		} else if err != nil {
			// An unreadable success or a transport timeout may have delivered the message.
			if strings.HasSuffix(path, "/messages") && (errors.Is(err, errResponseUnknown) || status/100 == 2) {
				return result, fmt.Errorf("%w: %w", errQQUnconfirmed, err)
			}
			return result, err
		} else if result.ErrCode != 0 || result.Code != 0 {
			err = &result.qqAPIError
		}
		expired := cmp.Or(result.ErrCode, result.Code) == qqTokenExpired
		if expired || status == http.StatusUnauthorized {
			b.invalidateToken(ctx, token)
		}
		if !expired || attempt > 0 || ctx.Err() != nil || status == http.StatusTooManyRequests {
			return result, err
		}
	}
}

func (b *Bot) sendQQMessage(ctx context.Context, path string, payload map[string]any, event groupMessage) error {
	if event.ID != "" {
		payload["msg_id"] = event.ID
		payload["msg_seq"] = max(1, event.replySeq)
	}
	result, err := b.postQQ(ctx, path, payload)
	if err != nil {
		return fmt.Errorf("msg_type=%d: %w", payload["msg_type"], err)
	}
	if result.ID == "" {
		return fmt.Errorf("%w: missing message ID", errQQUnconfirmed)
	}
	return nil
}
