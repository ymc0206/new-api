package model

import (
	"context"
	"database/sql"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	relaytypes "github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/types"

	"github.com/gin-gonic/gin"

	"gorm.io/gorm"
)

func applyExplicitLogTextFilter(tx *gorm.DB, column string, value string) (*gorm.DB, error) {
	if value == "" {
		return tx, nil
	}
	if strings.Contains(value, "%") {
		condition, pattern, err := buildLogLikeCondition(column, value)
		if err != nil {
			return nil, err
		}
		return tx.Where(condition, pattern), nil
	}
	return tx.Where(column+" = ?", value), nil
}

func buildLogLikeCondition(column string, value string) (string, string, error) {
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		pattern, err := sanitizeClickHouseLikePattern(value)
		if err != nil {
			return "", "", err
		}
		return column + " LIKE ?", pattern, nil
	}

	pattern, err := sanitizeLikePattern(value)
	if err != nil {
		return "", "", err
	}
	return column + " LIKE ? ESCAPE '!'", pattern, nil
}

func sanitizeClickHouseLikePattern(input string) (string, error) {
	input = strings.ReplaceAll(input, `\`, `\\`)
	input = strings.ReplaceAll(input, `_`, `\_`)

	if err := validateLikePattern(input); err != nil {
		return "", err
	}
	return input, nil
}

type Log struct {
	Id                  int     `json:"id" gorm:"index:idx_created_at_id,priority:2;index:idx_user_id_id,priority:2"`
	UserId              int     `json:"user_id" gorm:"index;index:idx_user_id_id,priority:1;index:idx_logs_user_type_created_at,priority:1"`
	CreatedAt           int64   `json:"created_at" gorm:"bigint;index:idx_created_at_id,priority:1;index:idx_created_at_type;index:idx_logs_user_type_created_at,priority:3"`
	Type                int     `json:"type" gorm:"index:idx_created_at_type;index:idx_logs_user_type_created_at,priority:2"`
	Content             string  `json:"content"`
	Username            string  `json:"username" gorm:"index;index:index_username_model_name,priority:2;default:''"`
	TokenName           string  `json:"token_name" gorm:"index;default:''"`
	ModelName           string  `json:"model_name" gorm:"index;index:index_username_model_name,priority:1;default:''"`
	ActualResponseModel *string `json:"actual_response_model" gorm:"type:varchar(100)"`
	Quota               int     `json:"quota" gorm:"default:0"`
	PromptTokens        int     `json:"prompt_tokens" gorm:"default:0"`
	CompletionTokens    int     `json:"completion_tokens" gorm:"default:0"`
	UseTime             int     `json:"use_time" gorm:"default:0"`
	IsStream            bool    `json:"is_stream"`
	ChannelId           int     `json:"channel" gorm:"index"`
	ChannelName         string  `json:"channel_name" gorm:"->"`
	TokenId             int     `json:"token_id" gorm:"default:0;index"`
	Group               string  `json:"group" gorm:"index"`
	Ip                  string  `json:"ip" gorm:"index;default:''"`
	RequestId           string  `json:"request_id,omitempty" gorm:"type:varchar(64);index:idx_logs_request_id;default:''"`
	UpstreamRequestId   string  `json:"upstream_request_id,omitempty" gorm:"type:varchar(128);index:idx_logs_upstream_request_id;default:''"`
	Other               string  `json:"other"`
}

type RecentRelayRequestCounts struct {
	Requests5m     int64   `gorm:"column:requests_5m"`
	Successes5m    int64   `gorm:"column:successes_5m"`
	Requests30m    int64   `gorm:"column:requests_30m"`
	Successes30m   int64   `gorm:"column:successes_30m"`
	Requests1h     int64   `gorm:"column:requests_1h"`
	Successes1h    int64   `gorm:"column:successes_1h"`
	AvgUseTime5m   float64 `gorm:"column:avg_use_time_5m"`
	AvgUseTime30m  float64 `gorm:"column:avg_use_time_30m"`
	AvgUseTime1h   float64 `gorm:"column:avg_use_time_1h"`
	LastRequest5m  int64   `gorm:"column:last_request_5m"`
	LastRequest30m int64   `gorm:"column:last_request_30m"`
	LastRequest1h  int64   `gorm:"column:last_request_1h"`
}

type RecentRelayRequestGroupCounts struct {
	GroupName string `gorm:"column:group_name"`
	RecentRelayRequestCounts
}

const recentRelayRequestSampleLimit = 5000

// RelayRequestSample contains only the fields needed for public traffic health.
// RequestId is used to deduplicate final results and must never be published.
type RelayRequestSample struct {
	CreatedAt int64
	Type      int
	RequestId string
	UseTime   int
	Group     string
	ModelName string
	TTFTMs    int64
}

// VisitSiteRequestSamples streams the complete window, newest first, so busy
// groups cannot displace other groups from the site status statistics.
func VisitSiteRequestSamples(start, end int64, visit func(RelayRequestSample)) error {
	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("")
	}
	rows, err := applyUserVisibleLogFilter(LOG_DB.Model(&Log{}), "other").
		Select("created_at", "type", "request_id", "use_time", "group", "model_name", "is_stream", "other").
		Where("created_at >= ? AND created_at <= ? AND type IN ? AND request_id <> ''", start, end, []int{LogTypeConsume, LogTypeError}).
		Where("token_id > 0 OR token_name IS NULL OR token_name <> ?", "Model test").
		Order(order).
		Rows()
	if err != nil {
		return err
	}
	defer rows.Close()

	// Read log metadata one row at a time and retain only the first-token timing.
	for rows.Next() {
		var sample RelayRequestSample
		var group, modelName sql.NullString
		var stream sql.NullBool
		var useTime sql.NullInt64
		var other sql.RawBytes
		if err := rows.Scan(&sample.CreatedAt, &sample.Type, &sample.RequestId, &useTime, &group, &modelName, &stream, &other); err != nil {
			return err
		}
		sample.Group = group.String
		sample.ModelName = modelName.String
		sample.UseTime = int(useTime.Int64)
		if sample.Type == LogTypeConsume && stream.Bool && len(other) > 0 {
			var timing struct {
				FirstResponseMs int64 `json:"frt"`
			}
			if common.Unmarshal(other, &timing) == nil && timing.FirstResponseMs > 0 {
				sample.TTFTMs = timing.FirstResponseMs
			}
		}
		visit(sample)
	}
	return rows.Err()
}

func GetRecentRelayRequestCounts(now int64) (RecentRelayRequestCounts, error) {
	if now <= 0 {
		now = common.GetTimestamp()
	}
	cutoff5m := now - 5*60
	cutoff30m := now - 30*60
	cutoff1h := now - 60*60

	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("")
	}
	rows := applyUserVisibleLogFilter(
		LOG_DB.Model(&Log{}).
			Select("created_at", "type", "request_id", "use_time").
			Where("created_at >= ? AND type IN ? AND request_id <> ''", cutoff1h, []int{LogTypeConsume, LogTypeError}),
		"other",
	).Order(order).Limit(recentRelayRequestSampleLimit)

	var counts RecentRelayRequestCounts
	err := LOG_DB.Table("(?) AS recent_relay_requests", rows).
		Select(`
			COUNT(DISTINCT CASE WHEN created_at >= ? THEN request_id END) AS requests_5m,
			COUNT(DISTINCT CASE WHEN created_at >= ? AND type = ? THEN request_id END) AS successes_5m,
			COUNT(DISTINCT CASE WHEN created_at >= ? THEN request_id END) AS requests_30m,
			COUNT(DISTINCT CASE WHEN created_at >= ? AND type = ? THEN request_id END) AS successes_30m,
			COUNT(DISTINCT request_id) AS requests_1h,
			COUNT(DISTINCT CASE WHEN type = ? THEN request_id END) AS successes_1h,
			AVG(CASE WHEN created_at >= ? THEN use_time END) AS avg_use_time_5m,
			AVG(CASE WHEN created_at >= ? THEN use_time END) AS avg_use_time_30m,
			AVG(use_time) AS avg_use_time_1h,
			MAX(CASE WHEN created_at >= ? THEN created_at END) AS last_request_5m,
			MAX(CASE WHEN created_at >= ? THEN created_at END) AS last_request_30m,
			MAX(created_at) AS last_request_1h
		`, cutoff5m, cutoff5m, LogTypeConsume, cutoff30m, cutoff30m, LogTypeConsume, LogTypeConsume, cutoff5m, cutoff30m, cutoff5m, cutoff30m).
		Scan(&counts).Error
	return counts, err
}

func GetRecentRelayRequestCountsByGroup(now int64) ([]RecentRelayRequestGroupCounts, error) {
	if now <= 0 {
		now = common.GetTimestamp()
	}
	cutoff5m := now - 5*60
	cutoff30m := now - 30*60
	cutoff1h := now - 60*60

	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("")
	}
	rows := applyUserVisibleLogFilter(
		LOG_DB.Model(&Log{}).
			Select("created_at", "type", "request_id", "use_time", logGroupCol+" AS group_name").
			Where("created_at >= ? AND type IN ? AND request_id <> ''", cutoff1h, []int{LogTypeConsume, LogTypeError}),
		"other",
	).Order(order).Limit(recentRelayRequestSampleLimit)

	var counts []RecentRelayRequestGroupCounts
	err := LOG_DB.Table("(?) AS recent_relay_requests", rows).
		Select(`
			group_name,
			COUNT(DISTINCT CASE WHEN created_at >= ? THEN request_id END) AS requests_5m,
			COUNT(DISTINCT CASE WHEN created_at >= ? AND type = ? THEN request_id END) AS successes_5m,
			COUNT(DISTINCT CASE WHEN created_at >= ? THEN request_id END) AS requests_30m,
			COUNT(DISTINCT CASE WHEN created_at >= ? AND type = ? THEN request_id END) AS successes_30m,
			COUNT(DISTINCT request_id) AS requests_1h,
			COUNT(DISTINCT CASE WHEN type = ? THEN request_id END) AS successes_1h,
			AVG(CASE WHEN created_at >= ? THEN use_time END) AS avg_use_time_5m,
			AVG(CASE WHEN created_at >= ? THEN use_time END) AS avg_use_time_30m,
			AVG(use_time) AS avg_use_time_1h,
			MAX(CASE WHEN created_at >= ? THEN created_at END) AS last_request_5m,
			MAX(CASE WHEN created_at >= ? THEN created_at END) AS last_request_30m,
			MAX(created_at) AS last_request_1h
		`, cutoff5m, cutoff5m, LogTypeConsume, cutoff30m, cutoff30m, LogTypeConsume, LogTypeConsume, cutoff5m, cutoff30m, cutoff5m, cutoff30m).
		Group("group_name").
		Order("group_name ASC").
		Scan(&counts).Error
	return counts, err
}

// don't use iota, avoid change log type value
const (
	LogTypeUnknown = 0
	LogTypeTopup   = 1
	LogTypeConsume = 2
	LogTypeManage  = 3
	LogTypeSystem  = 4
	LogTypeError   = 5
	LogTypeRefund  = 6
	LogTypeLogin   = 7
)

const logUserVisibleKey = "user_visible"

// MarkLogAdminOnly keeps a diagnostic log available to administrators while
// excluding it from all user-facing log queries.
func MarkLogAdminOnly(other any) {
	switch value := other.(type) {
	case map[string]interface{}:
		if value != nil {
			value[logUserVisibleKey] = false
		}
	case *LogOther:
		if value != nil {
			value.SetPublic(logUserVisibleKey, false)
		}
	}
}

func appendUpstreamRequestIdsAdminInfo(c *gin.Context, other map[string]any) {
	if c == nil || other == nil {
		return
	}
	chainValue, _ := c.Get(common.UpstreamRequestChainKey)
	chain, _ := chainValue.([]common.UpstreamRequestAttempt)
	requestIds := c.GetStringSlice(common.UpstreamRequestIdsKey)
	if len(requestIds) == 0 && len(chain) == 0 {
		return
	}
	adminInfo, ok := other["admin_info"].(map[string]any)
	if !ok || adminInfo == nil {
		adminInfo = make(map[string]any)
		other["admin_info"] = adminInfo
	}
	if len(chain) > 0 {
		adminInfo["upstream_request_chain"] = chain
	}
	adminInfo["upstream_request_ids"] = append([]string(nil), requestIds...)
	if sources, exists := c.Get(common.UpstreamRequestIdSourcesKey); exists {
		if sourceByRequestId, ok := sources.(map[string]string); ok && len(sourceByRequestId) > 0 {
			copiedSources := make(map[string]string, len(sourceByRequestId))
			for requestId, source := range sourceByRequestId {
				copiedSources[requestId] = source
			}
			adminInfo["upstream_request_id_sources"] = copiedSources
		}
	}
}

func appendUpstreamRequestIdsToLogOther(c *gin.Context, other *LogOther) {
	if c == nil || other == nil {
		return
	}
	chainValue, _ := c.Get(common.UpstreamRequestChainKey)
	chain, _ := chainValue.([]common.UpstreamRequestAttempt)
	requestIds := c.GetStringSlice(common.UpstreamRequestIdsKey)
	if len(requestIds) == 0 && len(chain) == 0 {
		return
	}
	if len(chain) > 0 {
		other.SetAdmin("upstream_request_chain", chain)
	}
	other.SetAdmin("upstream_request_ids", append([]string(nil), requestIds...))
	if sources, exists := c.Get(common.UpstreamRequestIdSourcesKey); exists {
		if sourceByRequestId, ok := sources.(map[string]string); ok && len(sourceByRequestId) > 0 {
			copiedSources := make(map[string]string, len(sourceByRequestId))
			for requestId, source := range sourceByRequestId {
				copiedSources[requestId] = source
			}
			other.SetAdmin("upstream_request_id_sources", copiedSources)
		}
	}
}

func applyUserVisibleLogFilter(tx *gorm.DB, column string) *gorm.DB {
	return tx.Where("("+column+" IS NULL OR "+column+" NOT LIKE ?)", `%"`+logUserVisibleKey+`":false%`)
}

func ensureLogRequestId(log *Log) {
	if log != nil && log.RequestId == "" {
		log.RequestId = common.NewRequestId()
	}
}

func createLog(log *Log) error {
	ensureLogRequestId(log)
	return LOG_DB.Create(log).Error
}

func clickHouseLogOrder(prefix string) string {
	return prefix + "created_at desc, " + prefix + "request_id desc"
}

func assignDisplayLogIds(logs []*Log, startIdx int) {
	for i := range logs {
		logs[i].Id = startIdx + i + 1
	}
}

func sanitizeErrorLogContents(logs []*Log) {
	for i := range logs {
		if logs[i].Type == LogTypeError {
			logs[i].Content = common.MessageWithoutRequestId(logs[i].Content)
		}
	}
}

// userErrorLogContent uses the message masked with the original channel context.
// Legacy rows predate that snapshot and retain their conservative projection,
// including when the original channel has been edited or deleted.
func userErrorLogContent(log *Log) string {
	var other struct {
		AdminInfo struct {
			UserErrorContent *string `json:"user_error_content"`
		} `json:"admin_info"`
	}
	if common.UnmarshalJsonStr(log.Other, &other) == nil && other.AdminInfo.UserErrorContent != nil {
		return common.MaskSensitiveInfo(common.MessageWithoutRequestId(*other.AdminInfo.UserErrorContent))
	}
	return common.MaskLegacyErrorLog(common.MessageWithoutRequestId(log.Content))
}

func formatUserLogs(logs []*Log, startIdx int) {
	sanitizeErrorLogContents(logs)
	for i := range logs {
		if logs[i].Type == LogTypeError {
			logs[i].Content = userErrorLogContent(logs[i])
		}
		logs[i].ChannelId = 0
		logs[i].ChannelName = ""
		logs[i].UpstreamRequestId = ""
		logs[i].ActualResponseModel = nil
		logs[i].formatForViewer(logOtherVisibilityUser)
	}
	assignDisplayLogIds(logs, startIdx)
}

// FormatAdminLogs removes root-only diagnostics while retaining operational
// admin_info. Root callers must not pass their results through this formatter.
func FormatAdminLogs(logs []*Log) {
	for i := range logs {
		logs[i].formatForViewer(logOtherVisibilityAdmin)
	}
}

// FormatRootLogs normalizes legacy metadata into the current scoped shape
// without removing root-only diagnostics.
func FormatRootLogs(logs []*Log) {
	for i := range logs {
		logs[i].formatForViewer(logOtherVisibilityRoot)
	}
}

func (log *Log) formatForViewer(visibility logOtherVisibility) {
	if log.Type == LogTypeError || log.Type == LogTypeRefund {
		log.Content = common.PublicErrorText(log.Content)
	}
	other := formatLogOtherJSON(log.Other, visibility)
	if log.Type == LogTypeError {
		log.Other = common.PublicErrorLogFieldsJSON(other)
		return
	}
	log.Other = common.PublicErrorFieldsJSON(other)
}

func GetLogByTokenId(tokenId int) (logs []*Log, err error) {
	order := "id desc"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("")
	}
	tx := applyUserVisibleLogFilter(LOG_DB.Model(&Log{}), "other")
	err = tx.Where("token_id = ?", tokenId).Order(order).Limit(common.MaxRecentItems).Find(&logs).Error
	formatUserLogs(logs, 0)
	return logs, err
}

func RecordLog(userId int, logType int, content *common.Message) {
	if logType == LogTypeConsume && !common.LogConsumeEnabled {
		return
	}
	username, _ := GetUsernameById(userId, false)
	other := NewLogOther()
	log := &Log{
		UserId:    userId,
		Username:  username,
		CreatedAt: common.GetTimestamp(),
		Type:      logType,
		Content:   other.setContent([]*common.Message{content}),
		Other:     other.JSONString(),
	}
	err := createLog(log)
	if err != nil {
		common.SysLog(common.LogText("failed to record log: %s", err.Error()))
	}
}

// RecordLogWithAdminInfo stores operator metadata under other.admin_info and
// an optional, user-visible operation descriptor under other.op for localization.
func RecordLogWithAdminInfo(userId int, logType int, content string, adminInfo *AuditAdminInfo, operation *AuditOperation, request ...*gin.Context) {
	if logType == LogTypeConsume && !common.LogConsumeEnabled {
		return
	}
	username, _ := GetUsernameById(userId, false)
	log := &Log{
		UserId:    userId,
		Username:  username,
		CreatedAt: common.GetTimestamp(),
		Type:      logType,
		Content:   content,
	}
	if logType == LogTypeManage {
		var c *gin.Context
		if len(request) > 0 {
			c = request[0]
		}
		actorRole := 0
		if c != nil {
			actorRole = c.GetInt("role")
		}
		RecordAuditLog(c, AuditLog{UserId: userId, Username: username, ActorRole: actorRole, Category: AuditCategoryOperation, Content: content, Other: AuditOther{AdminInfo: adminInfo, Op: operation}, Success: true})
		return
	}
	if len(request) > 0 && request[0] != nil {
		log.RequestId = request[0].GetString(common.RequestIdKey)
	}
	if adminInfo != nil || operation != nil {
		data, err := common.Marshal(AuditOther{AdminInfo: adminInfo, Op: operation})
		if err != nil {
			common.SysError(common.LogText("failed to encode log admin info: %s", err.Error()))
			return
		}
		log.Other = string(data)
	}
	if err := createLog(log); err != nil {
		common.SysLog(common.LogText("failed to record log: %s", err.Error()))
	}
}

// RecordLoginLog writes new login events to the independent audit table.
// username 由调用方传入（登录流程已持有用户对象），避免额外的数据库查询。
// content 为英文兜底文本（用于导出）；action+params 供前端本地化渲染。
// other 包含 login_method、user_agent 等结构化信息。
func RecordLoginLog(userId, actorRole int, username string, content string, ip string, action string, params map[string]any, other AuditOther, request ...*gin.Context) {
	other.Op = &AuditOperation{Action: action, Params: params}
	var c *gin.Context
	if len(request) > 0 {
		c = request[0]
	}
	RecordAuditLog(c, AuditLog{UserId: userId, Username: username, ActorRole: actorRole, Category: AuditCategoryLogin, Action: action, Content: content, Ip: ip, Other: other, Success: true})
}

// RecordOperationAuditLog writes new operation/security events to the audit table.
// logUserId 为日志归属者，管理审计日志应归属实际操作者；目标资源/用户放入
// action params。username 内部按 logUserId 查询。content 为英文兜底文本（导出/经典前端用）。
// action+params 写入 Other.op，供前端本地化渲染（普通用户可见，不含敏感信息）。
// adminInfo 存放操作者身份（写入 Other.admin_info，普通用户查询时剥离）；
// auditInfo 存放路由/方法/结果等中间件兜底信息（写入 Other.audit_info，普通用户查询时剥离）。
func RecordOperationAuditLog(logUserId, actorRole int, content string, ip string, action string, params map[string]any, adminInfo *AuditAdminInfo, auditInfo *AuditRequestInfo, request ...*gin.Context) {
	username, _ := GetUsernameById(logUserId, false)
	other := AuditOther{
		Op:        &AuditOperation{Action: action, Params: params},
		AdminInfo: adminInfo,
		AuditInfo: auditInfo,
	}
	var c *gin.Context
	if len(request) > 0 {
		c = request[0]
	}
	category := AuditCategoryOperation
	if adminInfo == nil {
		category = AuditCategorySecurity
	}
	status, success := 200, true
	if auditInfo != nil {
		status = auditInfo.Status
		success = auditInfo.Success
	}
	RecordAuditLog(c, AuditLog{UserId: logUserId, Username: username, ActorRole: actorRole, Category: category, Action: action, Content: content, Ip: ip, Status: status, Success: success, Other: other})
}

func RecordTopupLog(userId int, content *common.Message, callerIp string, paymentMethod string, callbackPaymentMethod string) {
	username, _ := GetUsernameById(userId, false)
	other := NewLogOther()
	other.MergeAdmin(map[string]any{
		"server_ip":               common.GetIp(),
		"node_name":               common.NodeName,
		"caller_ip":               callerIp,
		"payment_method":          paymentMethod,
		"callback_payment_method": callbackPaymentMethod,
		"version":                 common.Version,
	})
	log := &Log{
		UserId:    userId,
		Username:  username,
		CreatedAt: common.GetTimestamp(),
		Type:      LogTypeTopup,
		Content:   other.setContent([]*common.Message{content}),
		Ip:        callerIp,
		Other:     other.JSONString(),
	}
	err := createLog(log)
	if err != nil {
		common.SysLog(common.LogText("failed to record topup log: %s", err.Error()))
	}
}

func RecordErrorLog(c *gin.Context, userId int, channelId int, modelName string, actualResponseModel string, tokenName string, content string, tokenId int, useTimeSeconds int,
	isStream bool, group string, other *LogOther) {
	logger.LogInfo(c, common.LogText("record error log: userId=%d, channelId=%d, modelName=%s, tokenName=%s, content=%s", userId, channelId, modelName, tokenName, common.LocalLogPreview(content)))
	username := c.GetString("username")
	requestId := c.GetString(common.RequestIdKey)
	upstreamRequestId := c.GetString(common.UpstreamRequestIdKey)
	if other == nil {
		other = NewLogOther()
	}
	// The rejection already has its normal error content and a structured
	// plugin record. Keep plugin-supplied messages out of log metadata.
	if other.public["error_code"] != relaytypes.ErrorCodeRequestRejected {
		other.SetAdmin("user_error_content", common.MaskSensitiveInfo(common.MessageWithoutRequestId(content), common.UpstreamAddresses(c)...))
	}
	appendUpstreamRequestIdsToLogOther(c, other)
	otherStr := other.JSONString()
	// 判断是否需要记录 IP
	needRecordIp := false
	if settingMap, err := GetUserSetting(userId, false); err == nil {
		if settingMap.RecordIpLog {
			needRecordIp = true
		}
	}
	log := &Log{
		UserId:              userId,
		Username:            username,
		CreatedAt:           common.GetTimestamp(),
		Type:                LogTypeError,
		Content:             content,
		PromptTokens:        0,
		CompletionTokens:    0,
		TokenName:           tokenName,
		ModelName:           modelName,
		ActualResponseModel: nullableActualResponseModel(actualResponseModel),
		Quota:               0,
		ChannelId:           channelId,
		TokenId:             tokenId,
		UseTime:             useTimeSeconds,
		IsStream:            isStream,
		Group:               group,
		Ip: func() string {
			if needRecordIp {
				return c.ClientIP()
			}
			return ""
		}(),
		RequestId:         requestId,
		UpstreamRequestId: upstreamRequestId,
		Other:             otherStr,
	}
	err := createLog(log)
	if err != nil {
		logger.LogError(c, common.LogText("failed to record log: %s", err.Error()))
	}
}

type RecordConsumeLogParams struct {
	ChannelId           int               `json:"channel_id"`
	PromptTokens        int               `json:"prompt_tokens"`
	CompletionTokens    int               `json:"completion_tokens"`
	ModelName           string            `json:"model_name"`
	ActualResponseModel string            `json:"actual_response_model"`
	TokenName           string            `json:"token_name"`
	Quota               int               `json:"quota"`
	Content             []*common.Message `json:"content"`
	TokenId             int               `json:"token_id"`
	UseTimeSeconds      int               `json:"use_time_seconds"`
	IsStream            bool              `json:"is_stream"`
	Group               string            `json:"group"`
	Other               *LogOther         `json:"other"`
}

func RecordConsumeLog(c *gin.Context, userId int, params RecordConsumeLogParams) {
	// Request plugin report hooks read what the request settled, whether or
	// not consume logs are kept.
	common.SetContextKey(c, constant.ContextKeyConsumeLog, &params)
	if !common.LogConsumeEnabled {
		return
	}
	logger.LogInfo(c, common.LogText("record consume log: userId=%d, params=%s", userId, common.GetJsonString(params)))
	username := c.GetString("username")
	requestId := c.GetString(common.RequestIdKey)
	upstreamRequestId := c.GetString(common.UpstreamRequestIdKey)
	createdAt := common.GetTimestamp()
	other := params.Other
	if other == nil {
		other = NewLogOther()
	}
	appendUpstreamRequestIdsToLogOther(c, other)
	content := other.setContent(params.Content)
	otherStr := other.JSONString()
	// 判断是否需要记录 IP
	needRecordIp := false
	if settingMap, err := GetUserSetting(userId, false); err == nil {
		if settingMap.RecordIpLog {
			needRecordIp = true
		}
	}
	log := &Log{
		UserId:              userId,
		Username:            username,
		CreatedAt:           createdAt,
		Type:                LogTypeConsume,
		Content:             content,
		PromptTokens:        params.PromptTokens,
		CompletionTokens:    params.CompletionTokens,
		TokenName:           params.TokenName,
		ModelName:           params.ModelName,
		ActualResponseModel: nullableActualResponseModel(params.ActualResponseModel),
		Quota:               params.Quota,
		ChannelId:           params.ChannelId,
		TokenId:             params.TokenId,
		UseTime:             params.UseTimeSeconds,
		IsStream:            params.IsStream,
		Group:               params.Group,
		Ip: func() string {
			if needRecordIp {
				return c.ClientIP()
			}
			return ""
		}(),
		RequestId:         requestId,
		UpstreamRequestId: upstreamRequestId,
		Other:             otherStr,
	}
	err := createLog(log)
	if err != nil {
		logger.LogError(c, common.LogText("failed to record log: %s", err.Error()))
	}
	if common.DataExportEnabled {
		var cacheReadTokens, cacheCreationTokens int
		if other != nil {
			cacheReadTokens, _ = other.public["cache_tokens"].(int)
			// The settlement path already normalizes the cache creation total.
			// Do not add the 5m/1h breakdown again or infer tokens from prices.
			cacheCreationTokens, _ = other.public["cache_write_tokens"].(int)
		}
		LogQuotaData(QuotaDataLogParams{
			UserID:              userId,
			Username:            username,
			ModelName:           params.ModelName,
			Quota:               params.Quota,
			CreatedAt:           createdAt,
			TokenUsed:           params.PromptTokens + params.CompletionTokens,
			CacheReadTokens:     int64(cacheReadTokens),
			CacheCreationTokens: int64(cacheCreationTokens),
			UseGroup:            params.Group,
			TokenID:             params.TokenId,
			ChannelID:           params.ChannelId,
			NodeName:            common.NodeName,
		})
	}
}

func nullableActualResponseModel(model string) *string {
	model = strings.TrimSpace(model)
	if model == "" {
		return nil
	}
	return &model
}

type RecordTaskBillingLogParams struct {
	UserId    int
	LogType   int
	Content   []*common.Message
	ChannelId int
	ModelName string
	Quota     int
	TokenId   int
	Group     string
	Other     *LogOther
	NodeName  string // 任务发起节点；为空时回退当前节点
}

func RecordTaskBillingLog(params RecordTaskBillingLogParams) {
	if params.LogType == LogTypeConsume && !common.LogConsumeEnabled {
		return
	}
	username, _ := GetUsernameById(params.UserId, false)
	tokenName := ""
	if params.TokenId > 0 {
		if token, err := GetTokenById(params.TokenId); err == nil {
			tokenName = token.Name
		}
	}
	createdAt := common.GetTimestamp()
	other := params.Other
	if other == nil {
		other = NewLogOther()
	}
	log := &Log{
		UserId:    params.UserId,
		Username:  username,
		CreatedAt: createdAt,
		Type:      params.LogType,
		Content:   other.setContent(params.Content),
		TokenName: tokenName,
		ModelName: params.ModelName,
		Quota:     params.Quota,
		ChannelId: params.ChannelId,
		TokenId:   params.TokenId,
		Group:     params.Group,
		Other:     other.JSONString(),
	}
	err := createLog(log)
	if err != nil {
		common.SysLog(common.LogText("failed to record task billing log: %s", err.Error()))
	}
	if params.LogType == LogTypeConsume && common.DataExportEnabled {
		nodeName := params.NodeName
		if nodeName == "" {
			nodeName = common.NodeName
		}
		LogQuotaData(QuotaDataLogParams{
			UserID:    params.UserId,
			Username:  username,
			ModelName: params.ModelName,
			Quota:     params.Quota,
			CreatedAt: createdAt,
			UseGroup:  params.Group,
			TokenID:   params.TokenId,
			ChannelID: params.ChannelId,
			NodeName:  nodeName,
		})
	}
}

// LogFilter holds usage-log search criteria. Personal queries scope the logs
// by user ID before applying these filters.
type LogFilter struct {
	Type              int
	StartTimestamp    int64
	EndTimestamp      int64
	ModelName         string
	Username          string
	TokenName         string
	Channel           int
	Group             string
	RequestId         string
	UpstreamRequestId string
}

func (f LogFilter) apply(tx *gorm.DB) (*gorm.DB, error) {
	var err error
	if f.Type != LogTypeUnknown {
		tx = tx.Where("logs.type = ?", f.Type)
	}
	if tx, err = applyExplicitLogTextFilter(tx, "logs.model_name", f.ModelName); err != nil {
		return nil, err
	}
	if tx, err = applyExplicitLogTextFilter(tx, "logs.username", f.Username); err != nil {
		return nil, err
	}
	if f.TokenName != "" {
		tx = tx.Where("logs.token_name = ?", f.TokenName)
	}
	if f.RequestId != "" {
		tx = tx.Where("logs.request_id = ?", f.RequestId)
	}
	if f.UpstreamRequestId != "" {
		tx = tx.Where("logs.upstream_request_id = ?", f.UpstreamRequestId)
	}
	if f.StartTimestamp != 0 {
		tx = tx.Where("logs.created_at >= ?", f.StartTimestamp)
	}
	if f.EndTimestamp != 0 {
		tx = tx.Where("logs.created_at <= ?", f.EndTimestamp)
	}
	if f.Channel != 0 {
		tx = tx.Where("logs.channel_id = ?", f.Channel)
	}
	if f.Group != "" {
		tx = tx.Where("logs."+logGroupCol+" = ?", f.Group)
	}
	return tx, nil
}

func GetAllLogs(filter LogFilter, startIdx int, num int) (logs []*Log, total int64, err error) {
	tx, err := filter.apply(LOG_DB)
	if err != nil {
		return nil, 0, err
	}
	err = tx.Model(&Log{}).Count(&total).Error
	if err != nil {
		return nil, 0, err
	}
	order := "logs.created_at desc, logs.id desc"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("logs.")
	}
	err = tx.Order(order).Limit(num).Offset(startIdx).Find(&logs).Error
	if err != nil {
		return nil, 0, err
	}
	sanitizeErrorLogContents(logs)
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		assignDisplayLogIds(logs, startIdx)
	}

	channelIds := types.NewSet[int]()
	for _, log := range logs {
		if log.ChannelId != 0 {
			channelIds.Add(log.ChannelId)
		}
	}

	if channelIds.Len() > 0 {
		var channels []struct {
			Id   int    `gorm:"column:id"`
			Name string `gorm:"column:name"`
		}
		if common.MemoryCacheEnabled {
			// Cache get channel
			for _, channelId := range channelIds.Items() {
				if cacheChannel, err := CacheGetChannel(channelId); err == nil {
					channels = append(channels, struct {
						Id   int    `gorm:"column:id"`
						Name string `gorm:"column:name"`
					}{
						Id:   channelId,
						Name: cacheChannel.Name,
					})
				}
			}
		} else {
			// Bulk query channels from DB
			if err = DB.Table("channels").Select("id, name").Where("id IN ?", channelIds.Items()).Find(&channels).Error; err != nil {
				return logs, total, err
			}
		}
		channelMap := make(map[int]string, len(channels))
		for _, channel := range channels {
			channelMap[channel.Id] = channel.Name
		}
		for i := range logs {
			logs[i].ChannelName = channelMap[logs[i].ChannelId]
		}
	}

	return logs, total, err
}

const logSearchCountLimit = 10000

type UserConsumption struct {
	WalletQuota       int
	SubscriptionQuota int
	Count             int64
}

func GetUserConsumptionForPeriod(ctx context.Context, userID int, start, end int64) (UserConsumption, error) {
	var usage UserConsumption
	query := LOG_DB.WithContext(ctx).Model(&Log{}).
		Where("logs.user_id = ? AND logs.type = ? AND logs.created_at >= ? AND logs.created_at <= ?", userID, LogTypeConsume, start, end)
	query = applyUserVisibleLogFilter(query, "logs.other")
	// Count submissions once and include later debits in their own period.
	// Task adjustment logs have no request path. Refunds are separate events.
	const taskAdjustment = `logs.other NOT LIKE '%"request_path":%'
		AND logs.other LIKE '%"task_id":%' AND logs.other LIKE '%"pre_consumed_quota":%'
		AND logs.other LIKE '%"actual_quota":%'`
	const legacyTaskCharge = `logs.quota <> 0 AND logs.other LIKE '%"task_id":%'
		AND logs.other NOT LIKE '%"billing_source":%'
		AND (logs.other LIKE '%"is_task":true%' OR (` + taskAdjustment + `))`
	subscription := `%"billing_source":"subscription"%`
	err := query.Session(&gorm.Session{}).Select(`
		COALESCE(SUM(CASE WHEN (`+legacyTaskCharge+`) OR logs.other LIKE ? THEN 0 ELSE logs.quota END), 0) AS wallet_quota,
		COALESCE(SUM(CASE WHEN logs.other LIKE ? THEN logs.quota ELSE 0 END), 0) AS subscription_quota,
		COALESCE(SUM(CASE WHEN `+taskAdjustment+` THEN 0 ELSE 1 END), 0) AS count`, subscription, subscription).Scan(&usage).Error
	if err != nil {
		return UserConsumption{}, err
	}

	// Older task logs omitted billing_source. A separate log database
	// cannot join the task table, so look up the source by owner and task ID.
	var taskCharges []Log
	if err := query.Select("logs.quota", "logs.other").Where(legacyTaskCharge).Find(&taskCharges).Error; err != nil {
		return UserConsumption{}, err
	}
	legacyQuotas := make(map[string]int)
	for _, log := range taskCharges {
		var other struct {
			TaskID string `json:"task_id"`
		}
		if err := common.UnmarshalJsonStr(log.Other, &other); err != nil || other.TaskID == "" {
			return UserConsumption{}, fmt.Errorf("task billing log has no readable task ID")
		}
		legacyQuotas[other.TaskID] += log.Quota
	}
	for ids := range slices.Chunk(slices.Collect(maps.Keys(legacyQuotas)), 500) {
		var tasks []Task
		if err := DB.WithContext(ctx).Select("task_id", "private_data").Where("user_id = ? AND task_id IN ?", userID, ids).Find(&tasks).Error; err != nil {
			return UserConsumption{}, err
		}
		for _, task := range tasks {
			quota, found := legacyQuotas[task.TaskID]
			if !found {
				continue
			}
			if task.PrivateData.BillingSource == "subscription" {
				usage.SubscriptionQuota += quota
			} else {
				usage.WalletQuota += quota
			}
			delete(legacyQuotas, task.TaskID)
		}
	}
	if len(legacyQuotas) > 0 {
		return UserConsumption{}, fmt.Errorf("billing sources of %d tasks could not be recovered", len(legacyQuotas))
	}
	return usage, nil
}

func GetUserLogs(userId int, filter LogFilter, startIdx int, num int) (logs []*Log, total int64, err error) {
	tx, err := filter.apply(LOG_DB.Where("logs.user_id = ?", userId))
	if err != nil {
		return nil, 0, err
	}
	tx = applyUserVisibleLogFilter(tx, "logs.other")
	err = tx.Model(&Log{}).Limit(logSearchCountLimit).Count(&total).Error
	if err != nil {
		common.SysError(common.LogText("failed to count user logs: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to query logs")
	}
	order := "logs.id desc"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("logs.")
	}
	err = tx.Order(order).Limit(num).Offset(startIdx).Find(&logs).Error
	if err != nil {
		common.SysError(common.LogText("failed to search user logs: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to query logs")
	}

	formatUserLogs(logs, startIdx)
	return logs, total, err
}

// StreamAllLogs calls fn with each log matching filter, newest first, as an
// administrator with role sees it. Rows are read one at a time, so an export
// never holds the whole result in memory.
func StreamAllLogs(ctx context.Context, filter LogFilter, role int, fn func(*Log) error) error {
	tx, err := filter.apply(LOG_DB.WithContext(ctx))
	if err != nil {
		return err
	}
	visibility := logOtherVisibilityAdmin
	if role >= common.RoleRootUser {
		visibility = logOtherVisibilityRoot
	}
	channelNames := make(map[int]string)
	return streamLogs(tx, "logs.created_at desc, logs.id desc", func(log *Log) error {
		if log.Type == LogTypeError {
			log.Content = common.MessageWithoutRequestId(log.Content)
		}
		if log.ChannelId != 0 {
			name, ok := channelNames[log.ChannelId]
			if !ok {
				if channel, err := CacheGetChannel(log.ChannelId); err == nil {
					name = channel.Name
				}
				channelNames[log.ChannelId] = name
			}
			log.ChannelName = name
		}
		log.formatForViewer(visibility)
		return fn(log)
	})
}

// StreamUserLogs is StreamAllLogs for one user's own logs, shaped like the
// user log list.
func StreamUserLogs(ctx context.Context, userId int, filter LogFilter, fn func(*Log) error) error {
	tx, err := filter.apply(LOG_DB.WithContext(ctx).Where("logs.user_id = ?", userId))
	if err != nil {
		return err
	}
	tx = applyUserVisibleLogFilter(tx, "logs.other")
	count := 0
	return streamLogs(tx, "logs.id desc", func(log *Log) error {
		count++
		log.Id = count
		if log.Type == LogTypeError {
			log.Content = userErrorLogContent(log)
		}
		log.ChannelId = 0
		log.ChannelName = ""
		log.UpstreamRequestId = ""
		log.ActualResponseModel = nil
		log.formatForViewer(logOtherVisibilityUser)
		return fn(log)
	})
}

func streamLogs(tx *gorm.DB, order string, fn func(*Log) error) error {
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("logs.")
	}
	rows, err := tx.Model(&Log{}).Order(order).Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var log Log
		if err := LOG_DB.ScanRows(rows, &log); err != nil {
			return err
		}
		if err := fn(&log); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return reportDirectDatabaseError(tx, err)
	}
	return nil
}

type Stat struct {
	Quota int `json:"quota"`
	Rpm   int `json:"rpm"`
	Tpm   int `json:"tpm"`
}

func SumUsedQuota(logType int, startTimestamp int64, endTimestamp int64, modelName string, username string, tokenName string, channel int, group string) (stat Stat, err error) {
	logs, err := applyExplicitLogTextFilter(LOG_DB, "logs.username", username)
	if err != nil {
		return stat, err
	}
	return sumUsedQuota(logs, startTimestamp, endTimestamp, modelName, tokenName, channel, group)
}

func SumUserUsedQuota(userId int, startTimestamp, endTimestamp int64, modelName, tokenName string, channel int, group string) (Stat, error) {
	if userId <= 0 {
		return Stat{}, common.NewMessage("Invalid user ID")
	}
	return sumUsedQuota(LOG_DB.Where("logs.user_id = ?", userId), startTimestamp, endTimestamp, modelName, tokenName, channel, group)
}

func sumUsedQuota(logs *gorm.DB, startTimestamp, endTimestamp int64, modelName, tokenName string, channel int, group string) (stat Stat, err error) {
	filter := LogFilter{Type: LogTypeConsume, ModelName: modelName, TokenName: tokenName, Channel: channel, Group: group}
	logs, err = filter.apply(logs.Table("logs"))
	if err != nil {
		return stat, err
	}
	// Quota uses the requested time range. Rates use the same logs over the last minute.
	logs = logs.Session(&gorm.Session{})
	quotaQuery := logs.Select("COALESCE(sum(quota), 0) quota")
	if startTimestamp != 0 {
		quotaQuery = quotaQuery.Where("created_at >= ?", startTimestamp)
	}
	if endTimestamp != 0 {
		quotaQuery = quotaQuery.Where("created_at <= ?", endTimestamp)
	}
	rpmTpmQuery := logs.Select("count(*) rpm, COALESCE(sum(prompt_tokens), 0) + COALESCE(sum(completion_tokens), 0) tpm").
		Where("created_at >= ?", time.Now().Add(-time.Minute).Unix())
	if err := quotaQuery.Scan(&stat).Error; err != nil {
		common.SysError(common.LogText("failed to query log stat: %s", err.Error()))
		return stat, common.NewMessage("Failed to query statistics")
	}
	var rateStat struct {
		Rpm int
		Tpm int
	}
	if err := rpmTpmQuery.Scan(&rateStat).Error; err != nil {
		common.SysError(common.LogText("failed to query rpm/tpm stat: %s", err.Error()))
		return stat, common.NewMessage("Failed to query statistics")
	}
	stat.Rpm = rateStat.Rpm
	stat.Tpm = rateStat.Tpm

	return stat, nil
}

func CountOldLog(ctx context.Context, targetTimestamp int64) (int64, error) {
	var total int64
	if err := LOG_DB.WithContext(ctx).Model(&Log{}).Where("created_at < ?", targetTimestamp).Count(&total).Error; err != nil {
		return 0, err
	}
	return total, nil
}

func DeleteOldLogBatch(ctx context.Context, targetTimestamp int64, limit int) (int64, error) {
	if limit <= 0 {
		limit = 100
	}
	if nil != ctx.Err() {
		return 0, ctx.Err()
	}

	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		// ClickHouse DELETE is a heavy mutation that rewrites data parts, so
		// per-batch mutations would be pathologically slow. Remove all matching
		// rows in a single synchronous mutation regardless of limit; the reported
		// count lets the caller's progress loop complete in one pass.
		total, err := CountOldLog(ctx, targetTimestamp)
		if err != nil {
			return 0, err
		}
		if total == 0 {
			return 0, nil
		}
		if err := LOG_DB.WithContext(ctx).Exec(
			"ALTER TABLE logs DELETE WHERE created_at < ? SETTINGS mutations_sync = 1",
			targetTimestamp,
		).Error; err != nil {
			return 0, err
		}
		return total, nil
	}

	result := LOG_DB.WithContext(ctx).Where("created_at < ?", targetTimestamp).Limit(limit).Delete(&Log{})
	if nil != result.Error {
		return 0, result.Error
	}
	return result.RowsAffected, nil
}
