package model

import (
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/bytedance/gopkg/util/gopool"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

type Token struct {
	Id                 int            `json:"id"`
	UserId             int            `json:"user_id" gorm:"index"`
	Key                string         `json:"key" gorm:"type:varchar(128);uniqueIndex"`
	Status             int            `json:"status" gorm:"default:1"`
	Name               string         `json:"name" gorm:"index" `
	CreatedTime        int64          `json:"created_time" gorm:"bigint"`
	AccessedTime       int64          `json:"accessed_time" gorm:"bigint"`
	ExpiredTime        int64          `json:"expired_time" gorm:"bigint;default:-1"` // -1 means never expired
	RemainQuota        int            `json:"remain_quota" gorm:"default:0"`
	QuotaLimit         int            `json:"quota_limit" gorm:"default:0"`
	QuotaResetPeriod   string         `json:"quota_reset_period" gorm:"type:varchar(16);default:'never'"`
	QuotaNextResetAt   int64          `json:"quota_next_reset_at" gorm:"bigint;default:0"`
	QuotaResetAt       int64          `json:"-" gorm:"bigint;default:0"`
	UnlimitedQuota     bool           `json:"unlimited_quota"`
	ModelLimitsEnabled bool           `json:"model_limits_enabled"`
	ModelLimits        string         `json:"model_limits" gorm:"type:text"`
	AllowIps           *string        `json:"allow_ips" gorm:"default:''"`
	UsedQuota          int            `json:"used_quota" gorm:"default:0"` // used quota
	Group              string         `json:"group" gorm:"default:''"`
	CrossGroupRetry    bool           `json:"cross_group_retry"` // 跨分组重试，仅auto分组有效
	RoutingTemplateID  string         `json:"routing_template_id" gorm:"type:varchar(64);index"`
	GroupRouteConfig   string         `json:"group_route_config" gorm:"type:text"`
	GroupRouteSticky   bool           `json:"group_route_sticky" gorm:"default:false"`
	AutoGroups         string         `json:"-" gorm:"type:text"`
	CacheSchema        int            `json:"-" gorm:"-"`
	DeletedAt          gorm.DeletedAt `gorm:"index"`
	// 允许用此令牌查询所属用户的额度；新建令牌默认开启，已有令牌升级后保持关闭
	AllowUserQuotaQuery bool   `json:"allow_user_quota_query"`
	CacheExpiresAt      int64  `json:"-" gorm:"-"`
	CacheMAC            string `json:"-" gorm:"-"`
}

const TokenGroupRouteMaxCooldownSeconds = 31_536_000

const ManxueTestTokenPrefix = "manxuetest"
const manxueTestTokenSuffixLength = 48

func (token *Token) IsManxueTestToken() bool {
	return isManxueTestTokenKey(token.Key)
}

func isManxueTestTokenKey(key string) bool {
	return len(key) == len(ManxueTestTokenPrefix)+manxueTestTokenSuffixLength && strings.HasPrefix(key, ManxueTestTokenPrefix)
}

// User-managed keys exclude credentials issued for external tests.
func userManagedTokens(db *gorm.DB) *gorm.DB {
	column := clause.Column{Name: "key"}
	return db.Where(clause.Or(
		clause.Eq{Column: column, Value: nil},
		clause.Not(clause.Like{Column: column, Value: ManxueTestTokenPrefix + strings.Repeat("_", manxueTestTokenSuffixLength)}),
	))
}

type TokenGroupRoute struct {
	Group           string `json:"group"`
	Priority        int    `json:"priority"`
	CooldownSeconds int    `json:"cooldown_seconds"`
	Enabled         *bool  `json:"enabled,omitempty"`
}

func (route TokenGroupRoute) IsEnabled() bool {
	return route.Enabled == nil || *route.Enabled
}

func EnabledTokenGroupRoutes(routes []TokenGroupRoute) []TokenGroupRoute {
	enabled := make([]TokenGroupRoute, 0, len(routes))
	for _, route := range routes {
		if route.IsEnabled() {
			enabled = append(enabled, route)
		}
	}
	return enabled
}

func NormalizeTokenGroupRoutes(routes []TokenGroupRoute) ([]TokenGroupRoute, error) {
	if len(routes) == 0 {
		return nil, nil
	}

	seen := make(map[string]struct{}, len(routes))
	normalized := make([]TokenGroupRoute, 0, len(routes))
	for _, route := range routes {
		route.Group = strings.TrimSpace(route.Group)
		if route.Group == "" {
			return nil, errors.New("路由分组不能为空")
		}
		if _, ok := seen[route.Group]; ok {
			return nil, fmt.Errorf("路由分组 %s 重复", route.Group)
		}
		seen[route.Group] = struct{}{}
		if route.Priority < 0 {
			return nil, fmt.Errorf("路由分组 %s 的优先级不能小于 0", route.Group)
		}
		if route.CooldownSeconds <= 0 {
			return nil, fmt.Errorf("路由分组 %s 的冷却时间必须大于 0 秒", route.Group)
		}
		if route.CooldownSeconds > TokenGroupRouteMaxCooldownSeconds {
			return nil, fmt.Errorf("路由分组 %s 的冷却时间不能超过 %d 秒", route.Group, TokenGroupRouteMaxCooldownSeconds)
		}
		normalized = append(normalized, route)
	}

	sort.SliceStable(normalized, func(i, j int) bool {
		return normalized[i].Priority > normalized[j].Priority
	})
	return normalized, nil
}

func NormalizeTokenGroupRouteConfig(config string) (string, []TokenGroupRoute, error) {
	config = strings.TrimSpace(config)
	if config == "" {
		return "", nil, nil
	}
	routes := make([]TokenGroupRoute, 0)
	if err := common.Unmarshal([]byte(config), &routes); err != nil {
		return "", nil, fmt.Errorf("路由配置格式错误: %w", err)
	}
	normalized, err := NormalizeTokenGroupRoutes(routes)
	if err != nil {
		return "", nil, err
	}
	if len(normalized) == 0 {
		return "", nil, nil
	}
	data, err := common.Marshal(normalized)
	if err != nil {
		return "", nil, fmt.Errorf("路由配置序列化失败: %w", err)
	}
	return string(data), normalized, nil
}

// ResolveRoutingTemplate returns a request-local view. Never cache or persist
// this view: the stored template ID must be resolved against the latest snapshot.
func (token *Token) ResolveRoutingTemplate() (*Token, error) {
	effective := *token
	if token.RoutingTemplateID == "" {
		return &effective, nil
	}
	if userSetting, err := GetUserSetting(token.UserId, false); err == nil && userSetting.SmartRoutingTemplates != "" {
		var templates []operation_setting.SmartRoutingTemplate
		if common.UnmarshalJsonStr(userSetting.SmartRoutingTemplates, &templates) == nil {
			for _, template := range templates {
				if template.ID != token.RoutingTemplateID || !template.Enabled {
					continue
				}
				data, marshalErr := common.Marshal(template.GroupRoutes)
				if marshalErr != nil {
					return nil, marshalErr
				}
				config, routes, normalizeErr := NormalizeTokenGroupRouteConfig(string(data))
				if normalizeErr != nil || len(EnabledTokenGroupRoutes(routes)) == 0 {
					break
				}
				effective.Group = ""
				effective.AutoGroups = ""
				effective.CrossGroupRetry = false
				effective.GroupRouteConfig = config
				effective.GroupRouteSticky = template.GroupRouteSticky
				effective.ModelLimitsEnabled = len(template.ModelLimits) > 0
				effective.ModelLimits = strings.Join(template.ModelLimits, ",")
				return &effective, nil
			}
		}
	}
	setting := operation_setting.CurrentSmartRoutingSetting()
	if setting.Enabled {
		for _, template := range setting.Templates {
			if template.ID != token.RoutingTemplateID || !template.Enabled {
				continue
			}
			data, err := common.Marshal(template.GroupRoutes)
			if err != nil {
				return nil, err
			}
			config, routes, err := NormalizeTokenGroupRouteConfig(string(data))
			if err != nil || len(EnabledTokenGroupRoutes(routes)) == 0 {
				break
			}
			effective.Group = ""
			effective.AutoGroups = ""
			effective.CrossGroupRetry = false
			effective.GroupRouteConfig = config
			effective.GroupRouteSticky = template.GroupRouteSticky
			effective.ModelLimitsEnabled = len(template.ModelLimits) > 0
			effective.ModelLimits = strings.Join(template.ModelLimits, ",")
			return &effective, nil
		}
	}
	return nil, common.NewMessage("Routing template is unavailable")
}

func (token *Token) GetGroupRoutes() []TokenGroupRoute {
	_, routes, err := NormalizeTokenGroupRouteConfig(token.GroupRouteConfig)
	if err != nil {
		return nil
	}
	return EnabledTokenGroupRoutes(routes)
}

func (token *Token) GetAutoGroups() ([]string, error) {
	if token.AutoGroups == "" {
		return nil, nil
	}
	var groups []string
	if err := common.UnmarshalJsonStr(token.AutoGroups, &groups); err != nil {
		return nil, err
	}
	return groups, nil
}

func (token *Token) SetAutoGroups(groups []string) error {
	if len(groups) == 0 {
		token.AutoGroups = ""
		return nil
	}
	data, err := common.Marshal(groups)
	if err != nil {
		return err
	}
	token.AutoGroups = string(data)
	return nil
}

func (token *Token) Clean() {
	token.Key = ""
}

func MaskTokenKey(key string) string {
	if key == "" {
		return ""
	}
	if len(key) <= 4 {
		return strings.Repeat("*", len(key))
	}
	if len(key) <= 8 {
		return key[:2] + "****" + key[len(key)-2:]
	}
	return key[:4] + "**********" + key[len(key)-4:]
}

func (token *Token) GetFullKey() string {
	return token.Key
}

func (token *Token) GetMaskedKey() string {
	return MaskTokenKey(token.Key)
}

func (token *Token) GetIpLimits() []string {
	// delete empty spaces
	//split with \n
	ipLimits := make([]string, 0)
	if token.AllowIps == nil {
		return ipLimits
	}
	cleanIps := strings.ReplaceAll(*token.AllowIps, " ", "")
	if cleanIps == "" {
		return ipLimits
	}
	ips := strings.SplitSeq(cleanIps, "\n")
	for ip := range ips {
		ip = strings.TrimSpace(ip)
		ip = strings.ReplaceAll(ip, ",", "")
		if ip != "" {
			ipLimits = append(ipLimits, ip)
		}
	}
	return ipLimits
}

func GetAllUserTokens(userId int, startIdx int, num int) ([]*Token, error) {
	var tokens []*Token
	var err error
	err = userManagedTokens(DB).Where("user_id = ?", userId).Order("id desc").Limit(num).Offset(startIdx).Find(&tokens).Error
	if err != nil {
		return nil, err
	}
	for _, token := range tokens {
		if err := token.refreshQuotaIfDue(); err != nil {
			return nil, err
		}
	}
	return tokens, nil
}

// sanitizeLikePattern 校验并清洗用户输入的 LIKE 搜索模式。
// 规则：
//  1. 转义 ! 和 _（使用 ! 作为 ESCAPE 字符，兼容 MySQL/PostgreSQL/SQLite）
//  2. 连续的 % 合并为单个 %
//  3. 最多允许 2 个 %
//  4. 含 % 时（模糊搜索），去掉 % 后关键词长度必须 >= 2
//  5. 不含 % 时按精确匹配
func sanitizeLikePattern(input string) (string, error) {
	// 1. 先转义 ESCAPE 字符 ! 自身，再转义 _
	//    使用 ! 而非 \ 作为 ESCAPE 字符，避免 MySQL 中反斜杠的字符串转义问题
	input = strings.ReplaceAll(input, "!", "!!")
	input = strings.ReplaceAll(input, `_`, `!_`)

	if err := validateLikePattern(input); err != nil {
		return "", err
	}

	// 5. 无 % 时，精确全匹配
	return input, nil
}

func validateLikePattern(input string) error {
	// 1. 连续的 % 直接拒绝
	if strings.Contains(input, "%%") {
		return common.NewMessage("The search pattern cannot contain consecutive % wildcards")
	}

	// 2. 统计 % 数量，不得超过 2
	count := strings.Count(input, "%")
	if count > 2 {
		return common.NewMessage("The search pattern can contain at most 2 % wildcards")
	}

	// 3. 含 % 时，去掉 % 后关键词长度必须 >= 2
	if count > 0 {
		stripped := strings.ReplaceAll(input, "%", "")
		if len(stripped) < 2 {
			return common.NewMessage("Fuzzy search keywords must be at least 2 characters long")
		}
	}

	return nil
}

const searchHardLimit = 100

func SearchUserTokens(userId int, keyword string, token string, offset int, limit int) (tokens []*Token, total int64, err error) {
	// model 层强制截断
	if limit <= 0 || limit > searchHardLimit {
		limit = searchHardLimit
	}
	if offset < 0 {
		offset = 0
	}

	if token != "" {
		token = strings.TrimPrefix(token, "sk-")
	}

	// 超量用户（令牌数超过上限）只允许精确搜索，禁止模糊搜索
	maxTokens := operation_setting.GetMaxUserTokens()
	hasFuzzy := strings.Contains(keyword, "%") || strings.Contains(token, "%")
	if hasFuzzy {
		count, err := CountUserTokens(userId)
		if err != nil {
			common.SysLog(common.LogText("failed to count user tokens: %s", err.Error()))
			return nil, 0, common.NewMessage("Failed to get the token count")
		}
		if int(count) > maxTokens {
			return nil, 0, common.NewMessage("Token count exceeds the limit. Only exact search is allowed, do not use the % wildcard")
		}
	}

	baseQuery := userManagedTokens(DB.Model(&Token{})).Where("user_id = ?", userId)

	// 非空才加 LIKE 条件，空则跳过（不过滤该字段）
	if keyword != "" {
		keywordPattern, err := sanitizeLikePattern(keyword)
		if err != nil {
			return nil, 0, err
		}
		baseQuery = baseQuery.Where("name LIKE ? ESCAPE '!'", keywordPattern)
	}
	if token != "" {
		tokenPattern, err := sanitizeLikePattern(token)
		if err != nil {
			return nil, 0, err
		}
		baseQuery = baseQuery.Where(commonKeyCol+" LIKE ? ESCAPE '!'", tokenPattern)
	}

	// 先查匹配总数（用于分页，受 maxTokens 上限保护，避免全表 COUNT）
	err = baseQuery.Limit(maxTokens).Count(&total).Error
	if err != nil {
		common.SysError(common.LogText("failed to count search tokens: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search tokens")
	}

	// 再分页查数据
	err = baseQuery.Order("id desc").Offset(offset).Limit(limit).Find(&tokens).Error
	if err != nil {
		common.SysError(common.LogText("failed to search tokens: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search tokens")
	}
	for _, item := range tokens {
		if err := item.refreshQuotaIfDue(); err != nil {
			return nil, 0, err
		}
	}
	return tokens, total, nil
}

func ValidateUserToken(key string) (token *Token, err error) {
	if key == "" {
		return nil, ErrTokenNotProvided
	}
	// Keep the hot authentication path on the token cache. Status-changing
	// mutations synchronously invalidate that cache (see Update/SelectUpdate),
	// so normal requests do not pay an extra primary-database round trip.
	// An in-flight cache fill can still race with a mutation; callers that need
	// strict revocation should use the authoritative user/session path.
	token, err = GetTokenByKey(key, false)
	if err == nil {
		if token.Status == common.TokenStatusExhausted ||
			token.Status == common.TokenStatusExpired ||
			token.Status != common.TokenStatusEnabled {
			return token, ErrTokenInvalid
		}
		now := common.GetTimestamp()
		if token.IsManxueTestToken() && token.ExpiredTime <= now {
			return token, ErrTokenInvalid
		}
		if token.ExpiredTime != -1 && token.ExpiredTime < now {
			if !common.RedisEnabled {
				token.Status = common.TokenStatusExpired
				err := token.SelectUpdate()
				if err != nil {
					common.SysLog(common.LogText("failed to update token status%s", err.Error()))
				}
			}
			return token, ErrTokenInvalid
		}
		if !token.UnlimitedQuota && token.RemainQuota <= 0 {
			if !common.RedisEnabled {
				token.Status = common.TokenStatusExhausted
				// A concurrent rollover or owner edit may already have restored
				// the allowance or disabled the key.
				err := DB.Model(&Token{}).Where("id = ? AND status = ? AND unlimited_quota = ? AND remain_quota <= 0",
					token.Id, common.TokenStatusEnabled, false).Update("status", common.TokenStatusExhausted).Error
				if err != nil {
					common.SysLog(common.LogText("failed to update token status%s", err.Error()))
				}
			}
			return token, ErrTokenInvalid
		}
		effective, resolveErr := token.ResolveRoutingTemplate()
		if resolveErr != nil {
			return token, ErrTokenInvalid
		}
		return effective, nil
	}
	common.SysLog(common.LogText("ValidateUserToken: failed to get token: %s", err.Error()))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrTokenInvalid
	}
	return nil, fmt.Errorf("%w: %v", ErrDatabase, err)
}

func GetTokenByIds(id int, userId int) (*Token, error) {
	if id == 0 || userId == 0 {
		return nil, common.NewMessage("Token ID or user ID is empty")
	}
	token := Token{Id: id, UserId: userId}
	var err error = nil
	err = userManagedTokens(DB).First(&token, "id = ? and user_id = ?", id, userId).Error
	if err == nil {
		err = token.refreshQuotaIfDue()
	}
	return &token, err
}

func GetTokenById(id int) (*Token, error) {
	if id == 0 {
		return nil, errors.New("token id is empty")
	}
	token := Token{Id: id}
	var err error = nil
	err = DB.First(&token, "id = ?", id).Error
	if err == nil {
		err = token.refreshQuotaIfDue()
	}
	return &token, err
}

func GetTokenByKey(key string, fromDB bool) (token *Token, err error) {
	temporary := isManxueTestTokenKey(key)
	if !fromDB && !temporary && common.RedisEnabled {
		// Try Redis first
		token, err := cacheGetTokenByKey(key)
		if err == nil {
			if err := token.refreshQuotaIfDue(); err != nil {
				return nil, ErrDatabase
			}
			return token, nil
		}
		// Don't return error - fall through to DB
	}
	token = &Token{}
	// Suppress credential lookup SQL, including keys submitted with a different spelling.
	if err = DB.Session(&gorm.Session{Logger: logger.Discard}).Where(map[string]any{"key": key}).First(token).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		return nil, ErrDatabase
	}
	if token.IsManxueTestToken() {
		// Collation may match a variant. Authenticate only the exact issued key
		// and query the database every time so revocation takes effect immediately.
		if token.Key != key {
			return nil, gorm.ErrRecordNotFound
		}
		return token, nil
	}
	if err := token.refreshQuotaIfDue(); err != nil {
		return nil, ErrDatabase
	}
	if common.RedisEnabled {
		// 用数据库快照初始化或修复元数据，Lua 保留正在使用的额度计数。
		// 初始化失败不影响本次读取。
		if _, cacheErr := cacheInitToken(*token); cacheErr != nil {
			common.SysLog(common.LogText("failed to init token cache: %s", cacheErr.Error()))
		}
	}
	return token, nil
}

func (token *Token) Insert() error {
	var err error
	err = DB.Create(token).Error
	return err
}

// Update Make sure your token's fields is completed, because this will update non-zero values
func (token *Token) Update() error {
	return token.updateFields(false, "status", "remain_quota", "unlimited_quota", "quota_limit", "quota_reset_at", "quota_reset_period", "quota_next_reset_at")
}

// UpdateConfiguration leaves live counters and status alone during unrelated edits.
func (token *Token) UpdateConfiguration(previous Token) error {
	var fields []string
	refill := token.QuotaResetAt != previous.QuotaResetAt || token.UnlimitedQuota != previous.UnlimitedQuota || token.RemainQuota != previous.RemainQuota
	if refill {
		fields = append(fields, "remain_quota", "unlimited_quota", "quota_limit", "quota_reset_at")
	}
	if token.QuotaResetPeriod != previous.QuotaResetPeriod || token.QuotaNextResetAt != previous.QuotaNextResetAt {
		fields = append(fields, "quota_reset_period", "quota_next_reset_at")
	}
	restore := refill && (token.UnlimitedQuota || token.RemainQuota > 0) && previous.Status == common.TokenStatusExhausted &&
		(token.ExpiredTime == -1 || token.ExpiredTime > common.GetTimestamp())
	if restore {
		token.Status = common.TokenStatusEnabled
		fields = append(fields, "status")
	}
	return token.updateFields(restore, fields...)
}

func (token *Token) updateFields(restore bool, fields ...string) error {
	if cacheErr := invalidateTokenCacheForMutation(token.Key); cacheErr != nil {
		common.SysLog(common.LogText("failed to invalidate token cache before update: %s", cacheErr.Error()))
	}
	fields = append(fields, "name", "expired_time", "model_limits_enabled", "model_limits", "allow_ips", "group", "cross_group_retry", "group_route_config", "group_route_sticky", "auto_groups", "routing_template_id", "allow_user_quota_query")
	db := DB.Model(token).Where("user_id = ?", token.UserId)
	if restore {
		// Never reactivate a key disabled concurrently by the owner.
		db = db.Where("status = ?", common.TokenStatusExhausted)
	}
	result := db.Select(fields).Updates(token)
	if restore && result.Error == nil && result.RowsAffected == 0 {
		return common.NewMessage("The selected API key is unavailable.")
	}
	return result.Error
}

func (token *Token) UpdateGroupRouteConfig() (err error) {
	if cacheErr := invalidateTokenCacheForMutation(token.Key); cacheErr != nil {
		common.SysLog("failed to invalidate token cache before group route update: " + cacheErr.Error())
	}
	return DB.Model(token).Select("group_route_config").Updates(token).Error
}

func (token *Token) SelectUpdate() (err error) {
	if cacheErr := invalidateTokenCacheForMutation(token.Key); cacheErr != nil {
		common.SysLog(common.LogText("failed to invalidate token cache before status update: %s", cacheErr.Error()))
	}
	// This can update zero values
	return DB.Model(token).Select("accessed_time", "status").Updates(token).Error
}

func (token *Token) Delete() (err error) {
	if cacheErr := invalidateTokenCacheForMutation(token.Key); cacheErr != nil {
		common.SysLog(common.LogText("failed to invalidate token cache before delete: %s", cacheErr.Error()))
	}
	return DB.Delete(token).Error
}

func (token *Token) IsModelLimitsEnabled() bool {
	return token.ModelLimitsEnabled
}

func (token *Token) GetModelLimits() []string {
	if token.ModelLimits == "" {
		return []string{}
	}
	return strings.Split(token.ModelLimits, ",")
}

func (token *Token) GetModelLimitsMap() map[string]bool {
	limits := token.GetModelLimits()
	limitsMap := make(map[string]bool)
	for _, limit := range limits {
		limitsMap[limit] = true
	}
	return limitsMap
}

func DeleteTokenById(id int, userId int) (err error) {
	// Why we need userId here? In case user want to delete other's token.
	if id == 0 || userId == 0 {
		return common.NewMessage("Token ID or user ID is empty")
	}
	token := Token{Id: id, UserId: userId}
	err = userManagedTokens(DB).Where(token).First(&token).Error
	if err != nil {
		return err
	}
	return token.Delete()
}

func IncreaseTokenQuota(tokenId int, key string, quota int) (err error) {
	if quota < 0 {
		return errors.New("quota cannot be negative")
	}
	if common.RedisEnabled {
		gopool.Go(func() {
			// 守卫式增量：哈希不存在时跳过，由下次读取从数据库水合，
			// 绝不创建只有配额字段的残缺哈希。
			if _, err := cacheApplyTokenQuotaDelta(tokenId, key, int64(quota)); err != nil {
				common.SysLog(common.LogText("failed to increase token quota: %s", err.Error()))
			}
		})
	}
	if common.BatchUpdateEnabled {
		addNewRecord(BatchUpdateTypeTokenQuota, tokenId, quota)
		return nil
	}
	return increaseTokenQuota(DB, tokenId, quota)
}

func increaseTokenQuota(db *gorm.DB, id, quota int) error {
	return db.Model(&Token{}).Where("id = ?", id).Updates(
		map[string]any{
			"remain_quota":  gorm.Expr("remain_quota + ?", quota),
			"used_quota":    gorm.Expr("used_quota - ?", quota),
			"accessed_time": common.GetTimestamp(),
		},
	).Error
}

func DecreaseTokenQuota(id int, key string, quota int) (err error) {
	if quota < 0 {
		return errors.New("quota cannot be negative")
	}
	if common.RedisEnabled {
		// The next request on a reused connection can authenticate as soon
		// as settlement returns. Publish the debit before that cache read.
		if _, err := cacheApplyTokenQuotaDelta(id, key, int64(-quota)); err != nil {
			common.SysLog(common.LogText("failed to decrease token quota: %s", err.Error()))
		}
	}
	if common.BatchUpdateEnabled {
		addNewRecord(BatchUpdateTypeTokenQuota, id, -quota)
		return nil
	}
	return decreaseTokenQuota(id, quota)
}

func decreaseTokenQuota(id int, quota int) (err error) {
	err = DB.Model(&Token{}).Where("id = ?", id).Updates(
		map[string]any{
			"remain_quota":  gorm.Expr("remain_quota - ?", quota),
			"used_quota":    gorm.Expr("used_quota + ?", quota),
			"accessed_time": common.GetTimestamp(),
		},
	).Error
	return err
}

// CountUserTokens returns total number of tokens for the given user, used for pagination
func CountUserTokens(userId int) (int64, error) {
	var total int64
	err := userManagedTokens(DB.Model(&Token{})).Where("user_id = ?", userId).Count(&total).Error
	return total, err
}

// BatchUpdateTokens applies a validated configuration patch atomically. Only
// explicitly selected fields are written, preserving concurrent usage counters.
func BatchUpdateTokens(ids []int, userID int, updates map[string]any) (int, error) {
	ids = slices.Sorted(slices.Values(ids))
	ids = slices.Compact(ids)
	if userID <= 0 || len(ids) == 0 || len(ids) > 100 || ids[0] <= 0 || len(updates) == 0 {
		return 0, errors.New("Invalid parameters")
	}
	var tokens []Token
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := userManagedTokens(lockForUpdate(tx)).Where("user_id = ? AND id IN ?", userID, ids).Order("id").Find(&tokens).Error; err != nil {
			return err
		}
		if len(tokens) != len(ids) {
			return errors.New("API keys not found or inaccessible")
		}
		if updates["status"] == common.TokenStatusEnabled {
			for _, token := range tokens {
				expiry, quota, unlimited := token.ExpiredTime, token.RemainQuota, token.UnlimitedQuota
				if value, ok := updates["expired_time"].(int64); ok {
					expiry = value
				}
				if value, ok := updates["remain_quota"].(int); ok {
					quota = value
				}
				if value, ok := updates["unlimited_quota"].(bool); ok {
					unlimited = value
				}
				if expiry != -1 && expiry <= common.GetTimestamp() {
					return errors.New("Token has expired and cannot be enabled. Please modify the expiration time or set it to never expire")
				}
				if !unlimited && quota <= 0 {
					return errors.New("Token quota is exhausted and cannot be enabled. Please modify the remaining quota or set it to unlimited")
				}
			}
		}
		if err := invalidateTokensCache(tokens); err != nil {
			return err
		}
		return tx.Model(&Token{}).Where("user_id = ? AND id IN ?", userID, ids).Updates(updates).Error
	})
	if err != nil {
		return 0, err
	}
	// Renew the fence after commit so readers holding a pre-commit snapshot
	// cannot republish stale permissions after a long-running transaction.
	if err := invalidateTokensCache(tokens); err != nil {
		common.SysError("failed to invalidate token cache after batch update")
	}
	return len(tokens), nil
}

// BatchDeleteTokens 删除指定用户的一组令牌，返回成功删除数量
func BatchDeleteTokens(ids []int, userId int) (int, error) {
	if len(ids) == 0 {
		return 0, common.NewMessage("Token IDs cannot be empty")
	}

	tx := DB.Begin()

	var tokens []Token
	if err := userManagedTokens(tx).Where("user_id = ? AND id IN (?)", userId, ids).Find(&tokens).Error; err != nil {
		tx.Rollback()
		return 0, err
	}
	if err := invalidateTokensCache(tokens); err != nil {
		common.SysLog(common.LogText("failed to invalidate token cache before batch delete: %s", err.Error()))
	}

	if err := userManagedTokens(tx).Where("user_id = ? AND id IN (?)", userId, ids).Delete(&Token{}).Error; err != nil {
		tx.Rollback()
		return 0, err
	}

	if err := tx.Commit().Error; err != nil {
		return 0, err
	}
	return len(tokens), nil
}

func GetTokenKeysByTemplate(templateID string, userID int) ([]Token, error) {
	if templateID == "" || userID <= 0 {
		return nil, common.NewMessage("Invalid parameters")
	}
	var tokens []Token
	err := userManagedTokens(DB).Select("id", commonKeyCol).Where("user_id = ? AND routing_template_id = ?", userID, templateID).Order("id").Find(&tokens).Error
	return tokens, err
}

func GetTokenKeysByIds(ids []int, userId int) ([]Token, error) {
	var tokens []Token
	err := userManagedTokens(DB).Select("id", commonKeyCol).
		Where("user_id = ? AND id IN (?)", userId, ids).
		Find(&tokens).Error
	return tokens, err
}

// InvalidateUserTokensCache 清理指定用户所有令牌在 Redis 中的缓存，
// 配合 InvalidateUserCache 使用，可在用户被禁用/删除时立即阻断其令牌的请求。
// 下一次请求将从数据库重新加载令牌及用户状态，从而立即识别出被禁用的用户。
func InvalidateUserTokensCache(userId int) error {
	if !common.RedisEnabled {
		return nil
	}
	if userId <= 0 {
		return errors.New("invalid user id")
	}
	var tokens []Token
	if err := DB.Unscoped().
		Select("id", commonKeyCol).
		Where("user_id = ?", userId).
		Find(&tokens).Error; err != nil {
		return err
	}
	return invalidateTokensCache(tokens)
}

func invalidateTokensCache(tokens []Token) error {
	if !common.RedisEnabled {
		return nil
	}
	var firstErr error
	for _, t := range tokens {
		if t.Key == "" {
			continue
		}
		if err := invalidateTokenCacheForMutation(t.Key); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}
