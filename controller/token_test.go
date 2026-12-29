package controller

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/internal/testdb"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

type tokenAPIResponse struct {
	Success bool            `json:"success"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

type tokenPageResponse struct {
	Items []tokenResponseItem `json:"items"`
}

type tokenResponseItem struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Key    string `json:"key"`
	Status int    `json:"status"`
}

type tokenKeyResponse struct {
	Key string `json:"key"`
}

func decodeTokenModelsResponse(t *testing.T, recorder *httptest.ResponseRecorder) []string {
	t.Helper()
	response := decodeAPIResponse(t, recorder)
	if !response.Success {
		t.Fatalf("expected token models request to succeed, got message: %s", response.Message)
	}
	var models []string
	if err := common.Unmarshal(response.Data, &models); err != nil {
		t.Fatalf("failed to decode token models response: %v", err)
	}
	return models
}

type sqliteColumnInfo struct {
	Name string `gorm:"column:name"`
	Type string `gorm:"column:type"`
}

type legacyToken struct {
	Id                 int    `gorm:"primaryKey"`
	UserId             int    `gorm:"index"`
	Key                string `gorm:"column:key;type:char(48);uniqueIndex"`
	Status             int    `gorm:"default:1"`
	Name               string `gorm:"index"`
	CreatedTime        int64  `gorm:"bigint"`
	AccessedTime       int64  `gorm:"bigint"`
	ExpiredTime        int64  `gorm:"bigint;default:-1"`
	RemainQuota        int    `gorm:"default:0"`
	UnlimitedQuota     bool
	ModelLimitsEnabled bool
	ModelLimits        string  `gorm:"type:text"`
	AllowIps           *string `gorm:"default:''"`
	UsedQuota          int     `gorm:"default:0"`
	Group              string  `gorm:"column:group;default:''"`
	CrossGroupRetry    bool
	DeletedAt          gorm.DeletedAt `gorm:"index"`
}

func (legacyToken) TableName() string {
	return "tokens"
}

func openTokenControllerTestDB(t *testing.T) *gorm.DB {
	t.Helper()

	gin.SetMode(gin.TestMode)
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false

	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", strings.ReplaceAll(t.Name(), "/", "_"))
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to open sqlite db: %v", err)
	}
	model.DB = db
	model.LOG_DB = db

	t.Cleanup(func() {
		sqlDB, err := db.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
	})

	return db
}

func migrateTokenControllerTestDB(t *testing.T, db *gorm.DB) {
	t.Helper()

	if err := db.AutoMigrate(&model.Token{}); err != nil {
		t.Fatalf("failed to migrate token table: %v", err)
	}
}

func setupTokenControllerTestDB(t *testing.T) *gorm.DB {
	t.Helper()

	db := openTokenControllerTestDB(t)
	migrateTokenControllerTestDB(t, db)
	return db
}

func setupTokenModelsControllerTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	initModelListColumnNames(t)
	db := setupTokenControllerTestDB(t)
	if err := db.AutoMigrate(&model.Ability{}); err != nil {
		t.Fatalf("failed to migrate ability table: %v", err)
	}
	return db
}

func openTokenControllerExternalDB(t *testing.T, dialect string, dsn string) (*gorm.DB, *bool) {
	t.Helper()

	gin.SetMode(gin.TestMode)
	common.RedisEnabled = false

	var (
		db     *gorm.DB
		dbType common.DatabaseType
		err    error
	)
	switch dialect {
	case "mysql":
		dbType = common.DatabaseTypeMySQL
		db, err = gorm.Open(mysql.Open(dsn), &gorm.Config{})
	case "postgres":
		dbType = common.DatabaseTypePostgreSQL
		db, err = gorm.Open(postgres.Open(dsn), &gorm.Config{})
	default:
		t.Fatalf("unsupported dialect %q", dialect)
	}
	common.SetDatabaseTypes(dbType, dbType)
	if err != nil {
		t.Fatalf("failed to open %s db: %v", dialect, err)
	}

	model.DB = db
	model.LOG_DB = db

	if db.Migrator().HasTable("tokens") {
		t.Skipf("refusing to run %s migration compatibility test against external database because tokens table already exists", dialect)
	}

	managedTokensTable := new(bool)

	t.Cleanup(func() {
		if *managedTokensTable && db.Migrator().HasTable("tokens") {
			_ = db.Migrator().DropTable("tokens")
		}
		sqlDB, err := db.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
	})

	return db, managedTokensTable
}

func seedToken(t *testing.T, db *gorm.DB, userID int, name string, rawKey string) *model.Token {
	t.Helper()

	token := &model.Token{
		UserId:         userID,
		Name:           name,
		Key:            rawKey,
		Status:         common.TokenStatusEnabled,
		CreatedTime:    1,
		AccessedTime:   1,
		ExpiredTime:    -1,
		RemainQuota:    100,
		UnlimitedQuota: true,
		Group:          "default",
	}
	if err := db.Create(token).Error; err != nil {
		t.Fatalf("failed to create token: %v", err)
	}
	return token
}

func newAuthenticatedContext(t *testing.T, method string, target string, body any, userID int) (*gin.Context, *httptest.ResponseRecorder) {
	t.Helper()

	var requestBody *bytes.Reader
	if body != nil {
		payload, err := common.Marshal(body)
		if err != nil {
			t.Fatalf("failed to marshal request body: %v", err)
		}
		requestBody = bytes.NewReader(payload)
	} else {
		requestBody = bytes.NewReader(nil)
	}

	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(method, target, requestBody)
	if body != nil {
		ctx.Request.Header.Set("Content-Type", "application/json")
	}
	ctx.Set("id", userID)
	return ctx, recorder
}

func decodeAPIResponse(t *testing.T, recorder *httptest.ResponseRecorder) tokenAPIResponse {
	t.Helper()

	var response tokenAPIResponse
	if err := common.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("failed to decode api response: %v", err)
	}
	return response
}

func getSQLiteColumnType(t *testing.T, db *gorm.DB, tableName string, columnName string) string {
	t.Helper()

	var columns []sqliteColumnInfo
	if err := db.Raw("PRAGMA table_info(" + tableName + ")").Scan(&columns).Error; err != nil {
		t.Fatalf("failed to inspect %s schema: %v", tableName, err)
	}

	for _, column := range columns {
		if column.Name == columnName {
			return strings.ToLower(column.Type)
		}
	}

	t.Fatalf("column %s not found in %s schema", columnName, tableName)
	return ""
}

func getTokenKeyColumnType(t *testing.T, db *gorm.DB, dialect string) string {
	t.Helper()

	switch dialect {
	case "sqlite":
		return getSQLiteColumnType(t, db, "tokens", "key")
	case "mysql":
		var columnType string
		if err := db.Raw(`SELECT COLUMN_TYPE FROM information_schema.columns
			WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
			"tokens", "key").Scan(&columnType).Error; err != nil {
			t.Fatalf("failed to inspect mysql token key column: %v", err)
		}
		return strings.ToLower(columnType)
	case "postgres":
		var dataType string
		var maxLength sql.NullInt64
		if err := db.Raw(`SELECT data_type, character_maximum_length
			FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`,
			"tokens", "key").Row().Scan(&dataType, &maxLength); err != nil {
			t.Fatalf("failed to inspect postgres token key column: %v", err)
		}
		switch strings.ToLower(dataType) {
		case "character varying":
			return fmt.Sprintf("varchar(%d)", maxLength.Int64)
		case "character":
			return fmt.Sprintf("char(%d)", maxLength.Int64)
		default:
			if maxLength.Valid {
				return fmt.Sprintf("%s(%d)", strings.ToLower(dataType), maxLength.Int64)
			}
			return strings.ToLower(dataType)
		}
	default:
		t.Fatalf("unsupported dialect %q", dialect)
		return ""
	}
}

func getTokenAutoGroupsColumnType(t *testing.T, db *gorm.DB, dialect string) string {
	t.Helper()

	switch dialect {
	case "sqlite":
		return getSQLiteColumnType(t, db, "tokens", "auto_groups")
	case "mysql":
		var columnType string
		if err := db.Raw(`SELECT DATA_TYPE FROM information_schema.columns
			WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
			"tokens", "auto_groups").Scan(&columnType).Error; err != nil {
			t.Fatalf("failed to inspect mysql token auto_groups column: %v", err)
		}
		return strings.ToLower(columnType)
	case "postgres":
		var dataType string
		if err := db.Raw(`SELECT data_type FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`,
			"tokens", "auto_groups").Scan(&dataType).Error; err != nil {
			t.Fatalf("failed to inspect postgres token auto_groups column: %v", err)
		}
		return strings.ToLower(dataType)
	default:
		t.Fatalf("unsupported dialect %q", dialect)
		return ""
	}
}

func runTokenMigrationCompatibilityTest(t *testing.T, db *gorm.DB, dialect string, managedTokensTable *bool) {
	t.Helper()

	legacyKey := strings.Repeat("a", 48)
	longKey := strings.Repeat("b", 64)

	if err := db.AutoMigrate(&legacyToken{}); err != nil {
		t.Fatalf("failed to create legacy token schema: %v", err)
	}
	if managedTokensTable != nil {
		*managedTokensTable = true
	}
	if err := db.Create(&legacyToken{
		UserId:             7,
		Key:                legacyKey,
		Status:             common.TokenStatusEnabled,
		Name:               "legacy-token",
		CreatedTime:        1,
		AccessedTime:       1,
		ExpiredTime:        -1,
		RemainQuota:        100,
		UnlimitedQuota:     true,
		ModelLimitsEnabled: false,
		ModelLimits:        "",
		AllowIps:           common.GetPointer(""),
		UsedQuota:          0,
		Group:              "default",
		CrossGroupRetry:    false,
	}).Error; err != nil {
		t.Fatalf("failed to seed legacy token row: %v", err)
	}

	if got := getTokenKeyColumnType(t, db, dialect); got != "char(48)" {
		t.Fatalf("expected legacy key column type char(48), got %q", got)
	}

	migrateTokenControllerTestDB(t, db)

	if got := getTokenKeyColumnType(t, db, dialect); got != "varchar(128)" {
		t.Fatalf("expected migrated key column type varchar(128), got %q", got)
	}
	if !db.Migrator().HasColumn(&model.Token{}, "auto_groups") {
		t.Fatal("expected migration to add auto_groups column")
	}
	if got := getTokenAutoGroupsColumnType(t, db, dialect); got != "text" {
		t.Fatalf("expected migrated auto_groups column type text, got %q", got)
	}

	var migratedToken model.Token
	if err := db.First(&migratedToken, "name = ?", "legacy-token").Error; err != nil {
		t.Fatalf("failed to load migrated token row: %v", err)
	}
	if migratedToken.Key != legacyKey {
		t.Fatalf("expected migrated token key %q, got %q", legacyKey, migratedToken.Key)
	}
	if migratedToken.Name != "legacy-token" {
		t.Fatalf("expected migrated token name to be preserved, got %q", migratedToken.Name)
	}
	if migratedToken.AutoGroups != "" {
		t.Fatalf("expected legacy token to inherit global Auto groups, got %q", migratedToken.AutoGroups)
	}
	require.True(t, db.Migrator().HasColumn(&model.Token{}, "allow_user_quota_query"))
	assert.False(t, migratedToken.AllowUserQuotaQuery, "tokens created before the upgrade keep user quota queries off")

	inserted := model.Token{
		UserId:              8,
		Name:                "long-token",
		AllowUserQuotaQuery: true,
		Key:                 longKey,
		Status:              common.TokenStatusEnabled,
		CreatedTime:         1,
		AccessedTime:        1,
		ExpiredTime:         -1,
		RemainQuota:         200,
		UnlimitedQuota:      true,
		ModelLimitsEnabled:  false,
		ModelLimits:         "",
		AllowIps:            common.GetPointer(""),
		UsedQuota:           0,
		Group:               "default",
		CrossGroupRetry:     false,
	}
	if err := db.Create(&inserted).Error; err != nil {
		t.Fatalf("failed to insert long token after migration: %v", err)
	}

	// A second startup preserves both legacy denial and an explicitly enabled key.
	migrateTokenControllerTestDB(t, db)
	require.NoError(t, db.First(&migratedToken, "name = ?", "legacy-token").Error)
	assert.False(t, migratedToken.AllowUserQuotaQuery)

	var fetched model.Token
	if err := db.First(&fetched, "id = ?", inserted.Id).Error; err != nil {
		t.Fatalf("failed to fetch long token after migration: %v", err)
	}
	assert.True(t, fetched.AllowUserQuotaQuery)
	if fetched.Key != longKey {
		t.Fatalf("expected long token key %q, got %q", longKey, fetched.Key)
	}
}

func TestTokenAutoMigrateUsesVarchar128KeyColumn(t *testing.T) {
	db := setupTokenControllerTestDB(t)

	if got := getTokenKeyColumnType(t, db, "sqlite"); got != "varchar(128)" {
		t.Fatalf("expected key column type varchar(128), got %q", got)
	}
	if got := getSQLiteColumnType(t, db, "tokens", "auto_groups"); got != "text" {
		t.Fatalf("expected auto_groups column type text, got %q", got)
	}
}

func TestTokenMigrationFromChar48ToVarchar128(t *testing.T) {
	db := openTokenControllerTestDB(t)
	runTokenMigrationCompatibilityTest(t, db, "sqlite", nil)
}

func TestTokenMigrationFromChar48ToVarchar128MySQL(t *testing.T) {
	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set TEST_MYSQL_DSN to run mysql migration compatibility test")
	}

	db, managedTokensTable := openTokenControllerExternalDB(t, "mysql", dsn)
	runTokenMigrationCompatibilityTest(t, db, "mysql", managedTokensTable)
}

func TestTokenMigrationFromChar48ToVarchar128Postgres(t *testing.T) {
	dsn := os.Getenv("TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("set TEST_POSTGRES_DSN to run postgres migration compatibility test")
	}

	db, managedTokensTable := openTokenControllerExternalDB(t, "postgres", dsn)
	runTokenMigrationCompatibilityTest(t, db, "postgres", managedTokensTable)
}

func TestGetAllTokensMasksKeyInResponse(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	token := seedToken(t, db, 1, "list-token", "abcd1234efgh5678")
	seedToken(t, db, 2, "other-user-token", "zzzz1234yyyy5678")

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/?p=1&size=10", nil, 1)
	GetAllTokens(ctx)

	response := decodeAPIResponse(t, recorder)
	if !response.Success {
		t.Fatalf("expected success response, got message: %s", response.Message)
	}

	var page tokenPageResponse
	if err := common.Unmarshal(response.Data, &page); err != nil {
		t.Fatalf("failed to decode token page response: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("expected exactly one token, got %d", len(page.Items))
	}
	if page.Items[0].Key != token.GetMaskedKey() {
		t.Fatalf("expected masked key %q, got %q", token.GetMaskedKey(), page.Items[0].Key)
	}
	if strings.Contains(recorder.Body.String(), token.Key) {
		t.Fatalf("list response leaked raw token key: %s", recorder.Body.String())
	}
}

func TestSearchTokensMasksKeyInResponse(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	token := seedToken(t, db, 1, "searchable-token", "ijkl1234mnop5678")

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/search?keyword=searchable-token&p=1&size=10", nil, 1)
	SearchTokens(ctx)

	response := decodeAPIResponse(t, recorder)
	if !response.Success {
		t.Fatalf("expected success response, got message: %s", response.Message)
	}

	var page tokenPageResponse
	if err := common.Unmarshal(response.Data, &page); err != nil {
		t.Fatalf("failed to decode search response: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("expected exactly one search result, got %d", len(page.Items))
	}
	if page.Items[0].Key != token.GetMaskedKey() {
		t.Fatalf("expected masked search key %q, got %q", token.GetMaskedKey(), page.Items[0].Key)
	}
	if strings.Contains(recorder.Body.String(), token.Key) {
		t.Fatalf("search response leaked raw token key: %s", recorder.Body.String())
	}
}

func TestGetTokenMasksKeyInResponse(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	token := seedToken(t, db, 1, "detail-token", "qrst1234uvwx5678")

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/"+strconv.Itoa(token.Id), nil, 1)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetToken(ctx)

	response := decodeAPIResponse(t, recorder)
	if !response.Success {
		t.Fatalf("expected success response, got message: %s", response.Message)
	}

	var detail tokenResponseItem
	if err := common.Unmarshal(response.Data, &detail); err != nil {
		t.Fatalf("failed to decode token detail response: %v", err)
	}
	if detail.Key != token.GetMaskedKey() {
		t.Fatalf("expected masked detail key %q, got %q", token.GetMaskedKey(), detail.Key)
	}
	if strings.Contains(recorder.Body.String(), token.Key) {
		t.Fatalf("detail response leaked raw token key: %s", recorder.Body.String())
	}
}

func TestGetTokenModelsUsesFixedGroup(t *testing.T) {
	db := setupTokenModelsControllerTestDB(t)
	token := seedToken(t, db, 1, "vip-token", "vip1234token5678")
	if err := db.Model(token).Update("group", "vip").Error; err != nil {
		t.Fatalf("failed to update token group: %v", err)
	}
	if err := db.Create(&[]model.Ability{
		{Group: "default", Model: "default-only", ChannelId: 1, Enabled: true},
		{Group: "vip", Model: "vip-only", ChannelId: 2, Enabled: true},
		{Group: "vip", Model: "vip-disabled", ChannelId: 3, Enabled: false},
	}).Error; err != nil {
		t.Fatalf("failed to seed abilities: %v", err)
	}

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/"+strconv.Itoa(token.Id)+"/models", nil, 1)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenModels(ctx)

	models := decodeTokenModelsResponse(t, recorder)
	if len(models) != 1 || models[0] != "vip-only" {
		t.Fatalf("expected only vip group model, got %v", models)
	}
}

func TestGetTokenModelsUsesRouteGroupsAndModelLimits(t *testing.T) {
	db := setupTokenModelsControllerTestDB(t)
	token := seedToken(t, db, 1, "route-token", "route1234token5678")
	updates := map[string]any{
		"group_route_config":   `[{"group":"group-a","priority":2,"cooldown_seconds":60},{"group":"group-b","priority":1,"cooldown_seconds":60},{"group":"group-disabled","priority":0,"cooldown_seconds":60,"enabled":false}]`,
		"model_limits_enabled": true,
		"model_limits":         "model-b,model-disabled,missing-model",
	}
	if err := db.Model(token).Updates(updates).Error; err != nil {
		t.Fatalf("failed to update token routing settings: %v", err)
	}
	if err := db.Create(&[]model.Ability{
		{Group: "group-a", Model: "model-a", ChannelId: 1, Enabled: true},
		{Group: "group-b", Model: "model-b", ChannelId: 2, Enabled: true},
		{Group: "group-disabled", Model: "model-disabled", ChannelId: 3, Enabled: true},
		{Group: "unrelated", Model: "missing-model", ChannelId: 4, Enabled: true},
	}).Error; err != nil {
		t.Fatalf("failed to seed abilities: %v", err)
	}

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/"+strconv.Itoa(token.Id)+"/models", nil, 1)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenModels(ctx)

	models := decodeTokenModelsResponse(t, recorder)
	if len(models) != 1 || models[0] != "model-b" {
		t.Fatalf("expected route-group/model-limit intersection, got %v", models)
	}

	path := fmt.Sprintf("/api/token/%d/models?format=import", token.Id)
	ctx, recorder = newAuthenticatedContext(t, http.MethodGet, path, nil, 1)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenModels(ctx)
	require.Equal(t, http.StatusOK, recorder.Code)
	var details struct {
		Data []map[string]any `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &details))
	require.Len(t, details.Data, 1)
	assert.Equal(t, "model-b", details.Data[0]["id"])
	assert.Equal(t, "chat", details.Data[0]["kind"])
	assert.Contains(t, details.Data[0], "supported_endpoint_types")
	ctx, recorder = newAuthenticatedContext(t, http.MethodGet, path, nil, 2)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenModels(ctx)
	assert.NotContains(t, recorder.Body.String(), "model-b")
}

func TestGetTokenModelsDoesNotFallbackWhenAllRouteGroupsDisabled(t *testing.T) {
	db := setupTokenModelsControllerTestDB(t)
	token := seedToken(t, db, 1, "disabled-route-token", "disabled1234token5678")
	if err := db.Model(token).Update(
		"group_route_config",
		`[{"group":"group-disabled","priority":0,"cooldown_seconds":60,"enabled":false}]`,
	).Error; err != nil {
		t.Fatalf("failed to update token routing settings: %v", err)
	}
	if err := db.Create(&[]model.Ability{
		{Group: "default", Model: "default-model", ChannelId: 1, Enabled: true},
		{Group: "group-disabled", Model: "disabled-model", ChannelId: 2, Enabled: true},
	}).Error; err != nil {
		t.Fatalf("failed to seed abilities: %v", err)
	}

	ctx, recorder := newAuthenticatedContext(t, http.MethodGet, "/api/token/"+strconv.Itoa(token.Id)+"/models", nil, 1)
	ctx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenModels(ctx)

	if models := decodeTokenModelsResponse(t, recorder); len(models) != 0 {
		t.Fatalf("expected no models when every route is disabled, got %v", models)
	}
}

func TestClearTokenRouteCooldownRequiresOwnership(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	token := seedToken(t, db, 1, "route-cooldown-token", "cooldown1234token5678")
	require.NoError(t, db.Model(token).Update(
		"group_route_config",
		`[{"group":"primary","priority":2,"cooldown_seconds":60},{"group":"fallback","priority":1,"cooldown_seconds":60}]`,
	).Error)
	t.Cleanup(func() {
		service.ClearTokenGroupRouteState(token.Id)
	})

	service.FreezeTokenGroupRoute(token.Id, "primary", "gpt-test", "/v1/responses", 60)
	service.FreezeTokenGroupRoute(token.Id, "fallback", "gpt-test", "/v1/responses", 60)
	require.Len(t, service.ListTokenGroupRouteCooldowns(token.Id, common.GetTimestamp()), 2)

	unauthorizedCtx, unauthorizedRecorder := newAuthenticatedContext(
		t,
		http.MethodPost,
		"/api/token/"+strconv.Itoa(token.Id)+"/route/cooldown/clear",
		nil,
		2,
	)
	unauthorizedCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	ClearTokenRouteCooldown(unauthorizedCtx)

	unauthorizedResponse := decodeAPIResponse(t, unauthorizedRecorder)
	assert.False(t, unauthorizedResponse.Success)
	assert.Len(t, service.ListTokenGroupRouteCooldowns(token.Id, common.GetTimestamp()), 2)

	authorizedCtx, authorizedRecorder := newAuthenticatedContext(
		t,
		http.MethodPost,
		"/api/token/"+strconv.Itoa(token.Id)+"/route/cooldown/clear?group=primary",
		nil,
		1,
	)
	authorizedCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	ClearTokenRouteCooldown(authorizedCtx)

	authorizedResponse := decodeAPIResponse(t, authorizedRecorder)
	assert.True(t, authorizedResponse.Success)
	remainingCooldowns := service.ListTokenGroupRouteCooldowns(token.Id, common.GetTimestamp())
	require.Len(t, remainingCooldowns, 1)
	assert.Equal(t, "fallback", remainingCooldowns[0].Group)

	invalidGroupCtx, invalidGroupRecorder := newAuthenticatedContext(
		t,
		http.MethodPost,
		"/api/token/"+strconv.Itoa(token.Id)+"/route/cooldown/clear?group=unknown",
		nil,
		1,
	)
	invalidGroupCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	ClearTokenRouteCooldown(invalidGroupCtx)

	invalidGroupResponse := decodeAPIResponse(t, invalidGroupRecorder)
	assert.False(t, invalidGroupResponse.Success)
	assert.Len(t, service.ListTokenGroupRouteCooldowns(token.Id, common.GetTimestamp()), 1)

	clearAllCtx, clearAllRecorder := newAuthenticatedContext(
		t,
		http.MethodPost,
		"/api/token/"+strconv.Itoa(token.Id)+"/route/cooldown/clear",
		nil,
		1,
	)
	clearAllCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	ClearTokenRouteCooldown(clearAllCtx)

	clearAllResponse := decodeAPIResponse(t, clearAllRecorder)
	assert.True(t, clearAllResponse.Success)
	assert.Empty(t, service.ListTokenGroupRouteCooldowns(token.Id, common.GetTimestamp()))
}

func TestUpdateTokenMasksKeyInResponse(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	if err := db.AutoMigrate(&model.User{}); err != nil {
		t.Fatalf("failed to migrate user table: %v", err)
	}
	if err := db.Create(&model.User{
		Id:       1,
		Username: "token-owner",
		Password: "test-password",
		Group:    "default",
	}).Error; err != nil {
		t.Fatalf("failed to seed token owner: %v", err)
	}
	token := seedToken(t, db, 1, "editable-token", "yzab1234cdef5678")

	body := map[string]any{
		"id":                   token.Id,
		"name":                 "updated-token",
		"expired_time":         -1,
		"remain_quota":         100,
		"unlimited_quota":      true,
		"model_limits_enabled": false,
		"model_limits":         "",
		"group":                "default",
		"cross_group_retry":    false,
	}

	ctx, recorder := newAuthenticatedContext(t, http.MethodPut, "/api/token/", body, 1)
	UpdateToken(ctx)

	response := decodeAPIResponse(t, recorder)
	if !response.Success {
		t.Fatalf("expected success response, got message: %s", response.Message)
	}

	var detail tokenResponseItem
	if err := common.Unmarshal(response.Data, &detail); err != nil {
		t.Fatalf("failed to decode token update response: %v", err)
	}
	if detail.Key != token.GetMaskedKey() {
		t.Fatalf("expected masked update key %q, got %q", token.GetMaskedKey(), detail.Key)
	}
	if strings.Contains(recorder.Body.String(), token.Key) {
		t.Fatalf("update response leaked raw token key: %s", recorder.Body.String())
	}
}

func TestAddTokenRequiresGroup(t *testing.T) {
	setupTokenControllerTestDB(t)
	body := map[string]any{
		"name":            "missing-group",
		"expired_time":    -1,
		"remain_quota":    100,
		"unlimited_quota": true,
		"group":           "",
	}

	ctx, recorder := newAuthenticatedContext(t, http.MethodPost, "/api/token/", body, 1)
	AddToken(ctx)

	response := decodeAPIResponse(t, recorder)
	if response.Success {
		t.Fatal("expected an empty token group to be rejected")
	}
	if !strings.Contains(response.Message, "请选择分组") {
		t.Fatalf("expected group validation message, got %q", response.Message)
	}
}

func TestTokenExplicitFollowUserGroup(t *testing.T) {
	configureTokenAutoGroupsTest(t, "5", `["default","vip"]`)
	user := setupTokenAutoGroupsControllerTest(t)
	body := baseAutoTokenRequest("follow")
	body["follow_user_group"] = true
	ctx, recorder := newAuthenticatedContext(t, http.MethodPost, "/api/token/", body, user.Id)
	AddToken(ctx)
	require.False(t, decodeAPIResponse(t, recorder).Success, "cannot also select auto")

	body["group"] = ""
	ctx, recorder = newAuthenticatedContext(t, http.MethodPost, "/api/token/", body, user.Id)
	AddToken(ctx)
	require.True(t, decodeAPIResponse(t, recorder).Success)
	var saved model.Token
	require.NoError(t, model.DB.Where("name = ?", "follow").First(&saved).Error)
	assert.Empty(t, saved.Group)
	assert.False(t, saved.CrossGroupRetry)

	body["id"] = saved.Id
	for _, batch := range []bool{false, true} {
		require.NoError(t, model.DB.Model(&saved).Updates(map[string]any{
			"group": "auto", "cross_group_retry": true, "auto_groups": `["vip"]`,
		}).Error)
		if batch {
			updates := map[string]any{"group": "", "follow_user_group": true, "auto_groups": []string{}, "cross_group_retry": false, "group_route_config": "", "group_route_sticky": false}
			ctx, recorder = newAuthenticatedContext(t, http.MethodPut, "/api/token/batch", map[string]any{"ids": []int{saved.Id}, "updates": updates}, user.Id)
			UpdateTokenBatch(ctx)
		} else {
			ctx, recorder = newAuthenticatedContext(t, http.MethodPut, "/api/token/", body, user.Id)
			UpdateToken(ctx)
		}
		response := decodeAPIResponse(t, recorder)
		require.True(t, response.Success, response.Message)
		require.NoError(t, model.DB.First(&saved, saved.Id).Error)
		assert.Empty(t, saved.Group)
		assert.Empty(t, saved.AutoGroups)
		assert.False(t, saved.CrossGroupRetry)
		groups, err := service.TokenModelGroups(&saved, "vip")
		require.NoError(t, err)
		assert.Equal(t, []string{"vip"}, groups)
	}
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"vip":"VIP"}`))
	ctx, recorder = newAuthenticatedContext(t, http.MethodPut, "/api/token/", body, user.Id)
	UpdateToken(ctx)
	assert.False(t, decodeAPIResponse(t, recorder).Success, "cannot select an unavailable account group")
}

func TestGetTokenKeyRequiresOwnershipAndReturnsFullKey(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	token := seedToken(t, db, 1, "owned-token", "owner1234token5678")

	authorizedCtx, authorizedRecorder := newAuthenticatedContext(t, http.MethodPost, "/api/token/"+strconv.Itoa(token.Id)+"/key", nil, 1)
	authorizedCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenKey(authorizedCtx)

	authorizedResponse := decodeAPIResponse(t, authorizedRecorder)
	if !authorizedResponse.Success {
		t.Fatalf("expected authorized key fetch to succeed, got message: %s", authorizedResponse.Message)
	}

	var keyData tokenKeyResponse
	if err := common.Unmarshal(authorizedResponse.Data, &keyData); err != nil {
		t.Fatalf("failed to decode token key response: %v", err)
	}
	if keyData.Key != token.GetFullKey() {
		t.Fatalf("expected full key %q, got %q", token.GetFullKey(), keyData.Key)
	}

	unauthorizedCtx, unauthorizedRecorder := newAuthenticatedContext(t, http.MethodPost, "/api/token/"+strconv.Itoa(token.Id)+"/key", nil, 2)
	unauthorizedCtx.Params = gin.Params{{Key: "id", Value: strconv.Itoa(token.Id)}}
	GetTokenKey(unauthorizedCtx)

	unauthorizedResponse := decodeAPIResponse(t, unauthorizedRecorder)
	if unauthorizedResponse.Success {
		t.Fatalf("expected unauthorized key fetch to fail")
	}
	if strings.Contains(unauthorizedRecorder.Body.String(), token.Key) {
		t.Fatalf("unauthorized key response leaked raw token key: %s", unauthorizedRecorder.Body.String())
	}
}

func TestTokenAllowUserQuotaQueryOnCreateAndUpdate(t *testing.T) {
	for _, tc := range []struct {
		name   string
		target string
		stored *bool // nil creates the token through the API
		field  any   // nil omits allow_user_quota_query from the request
		want   bool
	}{
		{name: "create without the field turns it on", target: "/api/token/", want: true},
		{name: "create with false keeps it off", target: "/api/token/", field: false},
		{name: "update without the field keeps it on", target: "/api/token/", stored: common.GetPointer(true), want: true},
		{name: "update without the field keeps it off", target: "/api/token/", stored: common.GetPointer(false)},
		{name: "update turns it off", target: "/api/token/", stored: common.GetPointer(true), field: false},
		{name: "update turns it on", target: "/api/token/", stored: common.GetPointer(false), field: true, want: true},
		{name: "status update leaves it alone", target: "/api/token/?status_only=true", stored: common.GetPointer(true), field: false, want: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			configureTokenAutoGroupsTest(t, "5", `["default","vip"]`)
			user := setupTokenAutoGroupsControllerTest(t)
			db := model.DB
			body := map[string]any{"name": "quota-query", "group": "default", "expired_time": -1, "unlimited_quota": true, "status": common.TokenStatusEnabled}
			if tc.field != nil {
				body["allow_user_quota_query"] = tc.field
			}
			var recorder *httptest.ResponseRecorder
			if tc.stored == nil {
				var ctx *gin.Context
				ctx, recorder = newAuthenticatedContext(t, http.MethodPost, tc.target, body, user.Id)
				AddToken(ctx)
			} else {
				token := seedToken(t, db, user.Id, "quota-query", "quota-query-key")
				require.NoError(t, db.Model(token).Update("allow_user_quota_query", *tc.stored).Error)
				body["id"] = token.Id
				var ctx *gin.Context
				ctx, recorder = newAuthenticatedContext(t, http.MethodPut, tc.target, body, user.Id)
				UpdateToken(ctx)
			}
			response := decodeAPIResponse(t, recorder)
			require.True(t, response.Success, response.Message)

			var saved model.Token
			require.NoError(t, db.Where("name = ?", "quota-query").First(&saved).Error)
			assert.Equal(t, tc.want, saved.AllowUserQuotaQuery)
			if tc.stored != nil {
				var returned struct {
					AllowUserQuotaQuery bool `json:"allow_user_quota_query"`
				}
				require.NoError(t, common.Unmarshal(response.Data, &returned))
				assert.Equal(t, tc.want, returned.AllowUserQuotaQuery)
			}
		})
	}
}

func TestGetTokenUsageFollowsTheUserQuotaSwitchAndIPWhitelist(t *testing.T) {
	require.NoError(t, i18n.Init())
	for _, tc := range []struct {
		name          string
		allow         bool
		expired       bool
		disabled      bool
		banned        bool
		allowIps      string
		remoteAddr    string
		wantStatus    int
		wantUserQuota bool
	}{
		{name: "disabled key cannot query quota", allow: true, disabled: true, remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusUnauthorized},
		{name: "banned owner cannot query quota", allow: true, banned: true, remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusForbidden},
		{name: "switch off", remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusOK},
		{name: "switch on without IP whitelist", allow: true, remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusOK, wantUserQuota: true},
		{name: "switch on with matching IP whitelist", allow: true, allowIps: "198.51.100.1\n203.0.113.0/24", remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusOK, wantUserQuota: true},
		{name: "expired key with the switch on", allow: true, expired: true, remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusOK, wantUserQuota: true},
		{name: "switch on from an IP outside the whitelist", allow: true, allowIps: "198.51.100.1", remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusForbidden},
		{name: "switch off from an IP outside the whitelist", allowIps: "198.51.100.1", remoteAddr: "203.0.113.7:4321", wantStatus: http.StatusForbidden},
		{name: "unresolved client IP with a whitelist", allow: true, allowIps: "203.0.113.0/24", remoteAddr: "unresolved", wantStatus: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupTokenControllerTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.User{}))
			// Initialize production column quoting for the token key lookup.
			t.Setenv("LOG_SQL_DSN", "")
			require.NoError(t, model.InitLogDB())
			user := &model.User{Username: "quota-owner", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", Quota: 12345, UsedQuota: 678, AuthVersion: 1, AffCode: "quota-owner"}
			if tc.banned {
				user.Status = common.UserStatusDisabled
			}
			require.NoError(t, db.Create(user).Error)
			token := seedToken(t, db, user.Id, "usage-token", "usagekey1234")
			updates := map[string]any{"allow_user_quota_query": tc.allow, "allow_ips": tc.allowIps, "used_quota": 30}
			if tc.expired {
				updates["status"], updates["expired_time"] = common.TokenStatusExpired, 1
			}
			if tc.disabled {
				updates["status"] = common.TokenStatusDisabled
			}
			require.NoError(t, db.Model(token).Updates(updates).Error)

			router := gin.New()
			router.GET("/api/usage/token/", middleware.TokenAuthReadOnly(), GetTokenUsage)
			request := httptest.NewRequest(http.MethodGet, "/api/usage/token/", nil)
			request.Header.Set("Authorization", "Bearer sk-usagekey1234")
			request.RemoteAddr = tc.remoteAddr
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, request)

			require.Equal(t, tc.wantStatus, recorder.Code, recorder.Body.String())
			if tc.wantStatus != http.StatusOK {
				assert.NotContains(t, recorder.Body.String(), "total_available")
				return
			}
			var response struct {
				Code bool                       `json:"code"`
				Data map[string]json.RawMessage `json:"data"`
			}
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
			require.True(t, response.Code, recorder.Body.String())
			fields := []string{"expires_at", "labels", "model_limits", "model_limits_enabled", "name", "object", "quota_per_unit", "total_available", "total_granted", "total_used", "unlimited_quota"}
			if tc.wantUserQuota {
				fields = append(fields, "account", "user_quota")
			}
			slices.Sort(fields)
			assert.Equal(t, fields, slices.Sorted(maps.Keys(response.Data)))
			assert.JSONEq(t, `100`, string(response.Data["total_available"]))
			assert.JSONEq(t, `30`, string(response.Data["total_used"]))
			if tc.wantUserQuota {
				assert.JSONEq(t, `{"total_available":12345,"total_used":678}`, string(response.Data["user_quota"]))
				assert.JSONEq(t, `{"total_available":12345}`, string(response.Data["account"]))
			}
		})
	}
}

func TestAPITokenAuditDatabaseMatrix(t *testing.T) {
	for _, database := range []struct {
		name, env string
		typ       common.DatabaseType
	}{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "AUDIT_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "AUDIT_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
	} {
		for _, separateLog := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/separate_log=%v", database.name, separateLog), func(t *testing.T) {
				dsn := os.Getenv(database.env)
				if database.env != "" && dsn == "" {
					t.Skip(database.env + " is not configured")
				}
				previousDB, previousLogDB := model.DB, model.LOG_DB
				previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
				previousRedis, previousMaster, previousSecret := common.RedisEnabled, common.IsMasterNode, common.SessionSecret
				t.Cleanup(func() {
					model.DB, model.LOG_DB = previousDB, previousLogDB
					common.SetDatabaseTypes(previousMain, previousLog)
					common.RedisEnabled, common.IsMasterNode, common.SessionSecret = previousRedis, previousMaster, previousSecret
				})
				common.RedisEnabled, common.IsMasterNode = false, true
				common.SessionSecret = "api-token-audit-test-secret"
				t.Setenv("LOG_SQL_DSN", "")
				db, _ := newAuditTestDatabase(t, database.name, dsn)
				model.DB = db
				common.SetDatabaseTypes(database.typ, database.typ)
				if !separateLog {
					verifyRoutingTemplateMigration(t, db)
				}
				require.NoError(t, db.AutoMigrate(&model.User{}, &model.UserSession{}, &model.Token{}, &model.UserAccessToken{}))
				require.NoError(t, db.AutoMigrate(&model.Token{}))
				// Initialize production column quoting as well as the existing audit table.
				require.NoError(t, model.InitLogDB())
				if separateLog {
					logDB, _ := newAuditTestDatabase(t, database.name, dsn)
					model.LOG_DB = logDB
					require.NoError(t, model.MigrateAuditLogs())
				}
				versionSQL := "SELECT version()"
				if database.name == "sqlite" {
					versionSQL = "SELECT sqlite_version()"
				}
				var version string
				require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
				t.Logf("database version: %s", version)
				verifyAPITokenAudit(t)
				if separateLog {
					var count int64
					require.NoError(t, db.Model(&model.AuditLog{}).Count(&count).Error)
					assert.Zero(t, count, "all audit events must use the configured log database")
				}
			})
		}
	}
}

func verifyAPITokenAudit(t *testing.T) {
	t.Helper()
	user := &model.User{Username: "token-owner", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "token-owner"}
	require.NoError(t, model.DB.Create(user).Error)
	pat, _ := createScopedAccessToken(t, user.Id, 0, "api_key:reveal")
	other := &model.User{Username: "other-owner", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "other-owner"}
	require.NoError(t, model.DB.Create(other).Error)
	session := &model.UserSession{SID: "token-audit-session", UserID: user.Id, Version: 1, UserAuthVersion: 1, Status: model.UserSessionStatusActive, RefreshHash: "placeholder", LoginMethod: "password", LastActiveAt: time.Now().Unix(), ExpiresAt: time.Now().Add(time.Hour).Unix()}
	require.NoError(t, model.CreateUserSession(session))
	jwt, _, err := service.IssueAccessToken(service.AuthIdentity{UserID: user.Id, SessionID: session.SID, UserAuthVersion: 1, SessionVersion: 1})
	require.NoError(t, err)
	router := gin.New()
	router.Use(middleware.RequestId(), middleware.AccessTokenAudit())
	tokenRoutes := router.Group("/api/token", middleware.UserAuth(), middleware.TokenOperationAudit())
	tokenRoutes.POST("/", AddToken)
	tokenRoutes.PUT("/", UpdateToken)
	tokenRoutes.DELETE("/:id", DeleteToken)
	tokenRoutes.POST("/batch", DeleteTokenBatch)
	tokenRoutes.PUT("/batch", UpdateTokenBatch)
	tokenRoutes.POST("/batch/keys", middleware.DisableCache(), GetTokenKeysBatch)
	tokenRoutes.POST("/:id/key", func(c *gin.Context) {
		if c.GetHeader("X-Test-Limit") != "" {
			c.AbortWithStatusJSON(429, gin.H{"success": false})
			return
		}
		c.Next()
	}, GetTokenKey)
	tokenRoutes.GET("/", GetAllTokens)
	tokenRoutes.GET("/:id", GetToken)
	tokenRoutes.GET("/search", SearchTokens)
	router.GET("/template-relay", middleware.TokenAuth(), func(c *gin.Context) { common.ApiSuccess(c, c.GetStringMap("token_model_limit")) })
	router.GET("/api/audit/self", middleware.UserAuth(), GetAuditLogs)
	verifyTokenBatchUpdates(t, router, user.Id, other.Id, jwt)
	verifyTokenRoutingTemplates(t, router, user.Id, other.Id, jwt)

	for index, tc := range []struct {
		name, method, path, body, action string
		success                          bool
		params                           string
		initialStatus                    int
		failWrite, rateLimit, usePAT     bool
	}{
		{name: "create", method: "POST", path: "/", body: `{"name":"created","expired_time":-1,"unlimited_quota":true,"group":"default"}`, action: "token.create", success: true},
		{name: "invalid create", method: "POST", path: "/", body: `{"name":"attempt","remain_quota":-1}`, action: "token.create", params: `{"name":"attempt"}`},
		{name: "malformed body", method: "POST", path: "/", body: `{"key":"raw-body-secret"`, action: "token.create", params: `{}`},
		{name: "validation error exceeds audit buffer", method: "POST", path: "/", body: `{"remain_quota":` + strings.Repeat("9", 64*1024) + `}`, action: "token.create", params: `{}`},
		{name: "create storage failure", method: "POST", path: "/", body: `{"name":"attempt","unlimited_quota":true,"group":"default"}`, action: "token.create", params: `{"name":"attempt"}`, failWrite: true},
		{name: "normalized update", method: "PUT", path: "/", body: `{"id":$id,"name":"renamed","expired_time":-1,"remain_quota":200,"unlimited_quota":true,"group":"default","cross_group_retry":true,"allow_ips":""}`, action: "token.update", success: true, params: `{"id":$id,"name":"renamed","changed_fields":["name","remain_quota","group","cross_group_retry","auto_groups"]}`},
		{name: "configuration values stay private", method: "PUT", path: "/", body: `{"id":$id,"name":"owned","expired_time":42,"remain_quota":100,"unlimited_quota":false,"model_limits_enabled":true,"model_limits":"private-model-configuration","allow_ips":"203.0.113.57","group":"auto","cross_group_retry":true}`, action: "token.update", success: true, params: `{"id":$id,"name":"owned","changed_fields":["expired_time","unlimited_quota","model_limits_enabled","model_limits","allow_ips"]}`},
		{name: "unchanged update", method: "PUT", path: "/", body: `{"id":$id,"name":"owned","expired_time":-1,"remain_quota":100,"unlimited_quota":true,"group":"auto","cross_group_retry":true,"allow_ips":""}`, action: "token.update", success: true, params: `{"id":$id,"name":"owned","changed_fields":[]}`},
		{name: "user quota query update", method: "PUT", path: "/", body: `{"id":$id,"name":"owned","expired_time":-1,"remain_quota":100,"unlimited_quota":true,"group":"auto","cross_group_retry":true,"allow_ips":"","allow_user_quota_query":true}`, action: "token.update", success: true, params: `{"id":$id,"name":"owned","changed_fields":["allow_user_quota_query"]}`},
		{name: "successful response exceeds audit buffer", method: "PUT", path: "/", body: `{"id":$id,"name":"owned","expired_time":-1,"remain_quota":100,"unlimited_quota":true,"group":"auto","cross_group_retry":true,"allow_ips":"","model_limits":"` + strings.Repeat("m", 64*1024-128) + `"}`, action: "token.update", success: true, params: `{"id":$id,"name":"owned","changed_fields":["model_limits"]}`},
		{name: "update storage failure", method: "PUT", path: "/", body: `{"id":$id,"name":"failed-rename","unlimited_quota":true}`, action: "token.update", params: `{"id":$id,"name":"owned"}`, failWrite: true},
		{name: "foreign update", method: "PUT", path: "/", body: `{"id":$other,"name":"forged-name","unlimited_quota":true}`, action: "token.update", params: `{"id":$other}`},
		{name: "disable", method: "PUT", path: "/?status_only=true", body: `{"id":$id,"status":2}`, action: "token.status_update", success: true, params: `{"id":$id,"name":"owned","from":1,"to":2}`},
		{name: "enable", method: "PUT", path: "/?status_only=true", body: `{"id":$id,"status":1}`, action: "token.status_update", success: true, params: `{"id":$id,"name":"owned","from":2,"to":1}`, initialStatus: common.TokenStatusDisabled},
		{name: "expired enable", method: "PUT", path: "/?status_only=true", body: `{"id":$id,"status":1}`, action: "token.status_update", params: `{"id":$id,"name":"owned"}`, initialStatus: common.TokenStatusExpired},
		{name: "delete", method: "DELETE", path: "/$id", action: "token.delete", success: true, params: `{"id":$id,"name":"owned"}`},
		{name: "foreign delete", method: "DELETE", path: "/$other", action: "token.delete", params: `{"id":$other}`},
		{name: "missing delete", method: "DELETE", path: "/999999", action: "token.delete", params: `{"id":999999}`},
		{name: "key view", method: "POST", path: "/$id/key", action: "token.key_view", success: true, params: `{"id":$id,"name":"owned"}`},
		{name: "PAT key view", method: "POST", path: "/$id/key", action: "token.key_view", success: true, params: `{"id":$id,"name":"owned"}`, usePAT: true},
		{name: "foreign key view", method: "POST", path: "/$other/key", action: "token.key_view", params: `{"id":$other}`},
		{name: "rate limited key view", method: "POST", path: "/$id/key", action: "token.key_view", params: `{"id":$id}`, rateLimit: true},
		{name: "batch update", method: "PUT", path: "/batch", body: `{"ids":[$id,$id],"updates":{"allow_user_quota_query":false,"allow_ips":"203.0.113.57"}}`, action: "token.update_batch", success: true, params: `{"requested_ids":[$id,$id],"total":2,"count":1,"changed_fields":["allow_ips","allow_user_quota_query"]}`},
		{name: "batch update foreign rejects all", method: "PUT", path: "/batch", body: `{"ids":[$id,$other],"updates":{"status":2}}`, action: "token.update_batch", params: `{"requested_ids":[$id,$other],"total":2,"changed_fields":["status"]}`},
		{name: "batch update storage failure", method: "PUT", path: "/batch", body: `{"ids":[$id],"updates":{"status":2}}`, action: "token.update_batch", failWrite: true, params: `{"requested_ids":[$id],"total":1,"changed_fields":["status"]}`},
		{name: "batch delete partial and duplicate", method: "POST", path: "/batch", body: `{"ids":[$id,$id,$other,999999]}`, action: "token.delete_batch", success: true, params: `{"requested_ids":[$id,$id,$other,999999],"total":4,"count":1}`},
		{name: "empty batch delete", method: "POST", path: "/batch", body: `{"ids":[]}`, action: "token.delete_batch", params: `{"requested_ids":[],"total":0}`},
		{name: "batch keys partial and duplicate", method: "POST", path: "/batch/keys", body: `{"ids":[$id,$id,$other,999999]}`, action: "token.key_view_batch", success: true, params: `{"requested_ids":[$id,$id,$other,999999],"total":4,"count":1,"returned_ids":[$id]}`},
		{name: "batch keys no matches", method: "POST", path: "/batch/keys", body: `{"ids":[$other,999999]}`, action: "token.key_view_batch", success: true, params: `{"requested_ids":[$other,999999],"total":2,"count":0,"returned_ids":[]}`},
		{name: "empty batch keys", method: "POST", path: "/batch/keys", body: `{"ids":[]}`, action: "token.key_view_batch", params: `{"requested_ids":[],"total":0}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			empty := ""
			owned := &model.Token{UserId: user.Id, Name: "owned", Key: fmt.Sprintf("owned-key-secret-%d", index), Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 100, UnlimitedQuota: true, Group: "auto", CrossGroupRetry: true, AutoGroups: `["default"]`, AllowIps: &empty}
			if tc.initialStatus != 0 {
				owned.Status = tc.initialStatus
			}
			if owned.Status == common.TokenStatusExpired {
				owned.ExpiredTime = 1
			}
			foreign := &model.Token{UserId: other.Id, Name: "private-foreign-name", Key: fmt.Sprintf("foreign-key-secret-%d", index)}
			require.NoError(t, model.DB.Create(owned).Error)
			require.NoError(t, model.DB.Create(foreign).Error)
			replace := strings.NewReplacer("$id", strconv.Itoa(owned.Id), "$other", strconv.Itoa(foreign.Id))
			if tc.failWrite {
				fail := func(tx *gorm.DB) {
					if tx.Statement.Table == "tokens" {
						_ = tx.AddError(errors.New("raw-storage-error-secret"))
					}
				}
				if tc.method == "POST" {
					require.NoError(t, model.DB.Callback().Create().Before("gorm:create").Register("token-audit:fail", fail))
					t.Cleanup(func() { require.NoError(t, model.DB.Callback().Create().Remove("token-audit:fail")) })
				} else {
					require.NoError(t, model.DB.Callback().Update().Before("gorm:update").Register("token-audit:fail", fail))
					t.Cleanup(func() { require.NoError(t, model.DB.Callback().Update().Remove("token-audit:fail")) })
				}
			}
			request := httptest.NewRequest(tc.method, "/api/token"+replace.Replace(tc.path), strings.NewReader(replace.Replace(tc.body)))
			credential := jwt
			if tc.usePAT {
				credential = pat
			}
			request.Header.Set("Authorization", "Bearer "+credential)
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("User-Agent", "api-token-audit-client")
			request.RemoteAddr = "192.0.2.12:4321"
			if tc.rateLimit {
				request.Header.Set("X-Test-Limit", "1")
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if strings.Contains(tc.name, "exceeds audit buffer") {
				assert.Greater(t, response.Body.Len(), 64*1024)
			}
			var events []model.AuditLog
			require.NoError(t, model.LOG_DB.Where("request_id = ?", response.Header().Get(common.RequestIdKey)).Find(&events).Error)
			expectedEvents := 1
			if tc.usePAT {
				expectedEvents = 2
			}
			require.Len(t, events, expectedEvents, response.Body.String())
			var operation *model.AuditLog
			for i := range events {
				if events[i].Category == model.AuditCategorySecurity {
					require.Nil(t, operation, "one operation event per request")
					operation = &events[i]
				} else {
					assert.Equal(t, model.AuditCategoryAccessToken, events[i].Category)
					assert.Equal(t, model.AccessTokenFingerprint(pat), events[i].TokenRef)
				}
			}
			require.NotNil(t, operation)
			assert.Equal(t, tc.action, operation.Action)
			assert.Equal(t, tc.success, operation.Success)
			assert.Equal(t, response.Code, operation.Status)
			if tc.rateLimit {
				assert.Equal(t, 429, response.Code)
			} else {
				assert.Equal(t, 200, response.Code)
				assert.Equal(t, tc.success, decodeAPIResponse(t, response).Success)
			}
			assert.Equal(t, user.Id, operation.UserId)
			assert.Equal(t, user.Username, operation.Username)
			assert.Equal(t, common.RoleCommonUser, operation.ActorRole)
			assert.Equal(t, "192.0.2.12", operation.Ip)
			assert.Equal(t, "api-token-audit-client", operation.UserAgent)
			assert.Equal(t, tc.method, operation.Method)
			expectedRoute := strings.NewReplacer("$id", ":id", "$other", ":id", "999999", ":id").Replace(strings.Split(tc.path, "?")[0])
			assert.Equal(t, "/api/token"+expectedRoute, operation.Route)
			assert.NotEmpty(t, operation.RequestId)
			assert.Empty(t, operation.TokenRef)
			assert.Nil(t, operation.Other.AdminInfo)
			authMethod := "session"
			if tc.usePAT {
				authMethod = "access_token"
			}
			assert.Equal(t, authMethod, operation.AuthMethod)
			require.NotNil(t, operation.Other.Op)
			assert.Equal(t, tc.action, operation.Other.Op.Action)
			params, err := common.Marshal(operation.Other.Op.Params)
			require.NoError(t, err)
			if tc.name == "create" {
				var created model.Token
				require.NoError(t, model.DB.Where("user_id = ? AND name = ?", user.Id, "created").First(&created).Error)
				assert.JSONEq(t, fmt.Sprintf(`{"id":%d,"name":"created"}`, created.Id), string(params))
				assert.NotContains(t, string(params), created.Key)
			} else if tc.params == `{}` {
				assert.Empty(t, operation.Other.Op.Params)
			} else {
				assert.JSONEq(t, replace.Replace(tc.params), string(params))
			}
			encoded, err := common.Marshal(events)
			require.NoError(t, err)
			for _, secret := range []string{pat, jwt, owned.Key, foreign.Key, foreign.Name, "raw-body-secret", "raw-storage-error-secret", "private-model-configuration", "203.0.113.57", "Authorization"} {
				assert.NotContains(t, string(encoded), secret)
			}
			if tc.action == "token.key_view" && tc.success {
				assert.Contains(t, response.Body.String(), owned.GetFullKey())
			}
		})
	}

	t.Run("bounded batch metadata", func(t *testing.T) {
		ids := make([]int, 101)
		for i := range ids {
			ids[i] = 10000 + i
		}
		body, err := common.Marshal(TokenBatch{Ids: ids})
		require.NoError(t, err)
		for _, path := range []string{"/api/token/batch", "/api/token/batch/keys"} {
			request := httptest.NewRequest("POST", path, bytes.NewReader(body))
			request.Header.Set("Authorization", "Bearer "+jwt)
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			var event model.AuditLog
			require.NoError(t, model.LOG_DB.Where("request_id = ?", response.Header().Get(common.RequestIdKey)).First(&event).Error)
			var params struct {
				IDs       []int `json:"requested_ids"`
				Truncated bool  `json:"requested_ids_truncated"`
				Total     int   `json:"total"`
				Count     *int  `json:"count"`
			}
			encoded, err := common.Marshal(event.Other.Op.Params)
			require.NoError(t, err)
			require.NoError(t, common.Unmarshal(encoded, &params))
			assert.Equal(t, ids[:100], params.IDs)
			assert.True(t, params.Truncated)
			assert.Equal(t, 101, params.Total)
			assert.Equal(t, path == "/api/token/batch", event.Success)
			if event.Success {
				require.NotNil(t, params.Count)
				assert.Zero(t, *params.Count)
			} else {
				assert.Nil(t, params.Count)
			}
		}
	})

	t.Run("reads and unauthenticated writes add no operation audit", func(t *testing.T) {
		for _, tc := range []struct{ method, path, credential string }{
			{"GET", "/api/token/", jwt}, {"GET", "/api/token/search?keyword=private-search", jwt},
			{"GET", "/api/token/999999", jwt}, {"POST", "/api/token/", ""},
		} {
			response := auditRequest(router, tc.method, tc.path, tc.credential)
			var count int64
			require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Where("request_id = ?", response.Header().Get(common.RequestIdKey)).Count(&count).Error)
			assert.Zero(t, count)
		}
	})

	t.Run("self audit excludes other owners", func(t *testing.T) {
		model.RecordAuditLog(nil, model.AuditLog{UserId: other.Id, Username: other.Username, ActorRole: common.RoleCommonUser, Category: model.AuditCategorySecurity, Action: "token.delete", Content: "other-user-audit", Success: true})
		response := auditRequest(router, "GET", "/api/audit/self?category=security&page_size=100", jwt)
		assert.Equal(t, 200, response.Code)
		assert.Contains(t, response.Body.String(), "token.create")
		assert.NotContains(t, response.Body.String(), "other-user-audit")
	})

	t.Run("audit storage failure preserves operation result", func(t *testing.T) {
		require.NoError(t, model.LOG_DB.Callback().Create().Before("gorm:create").Register("token-audit:log-fail", func(tx *gorm.DB) {
			if tx.Statement.Table == "audit_logs" {
				_ = tx.AddError(errors.New("audit unavailable"))
			}
		}))
		t.Cleanup(func() { require.NoError(t, model.LOG_DB.Callback().Create().Remove("token-audit:log-fail")) })
		request := httptest.NewRequest("POST", "/api/token/", strings.NewReader(`{"name":"audit-down","unlimited_quota":true,"group":"default"}`))
		request.Header.Set("Authorization", "Bearer "+jwt)
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		require.True(t, decodeAPIResponse(t, response).Success)
		var count int64
		require.NoError(t, model.DB.Model(&model.Token{}).Where("name = ?", "audit-down").Count(&count).Error)
		assert.EqualValues(t, 1, count)
	})
}

// verifyTokenBatchUpdates runs against each real database in the audit matrix,
// including a separately configured log database.
func verifyTokenBatchUpdates(t *testing.T, router *gin.Engine, userID, otherID int, jwt string) {
	t.Helper()
	writer, _ := createScopedAccessToken(t, userID, 0, "api_key:write")
	reader, _ := createScopedAccessToken(t, userID, 0, "api_key:read")
	expired, _ := createScopedAccessToken(t, userID, time.Now().Unix()-1, "api_key:write")
	for index, tc := range []struct {
		name, updates, contentType, auth, routing                     string
		foreign, missing, empty, tooMany, expired, exhausted, success bool
		wantStatus                                                    int
		wantQuota                                                     int
		wantUnlimited                                                 bool
	}{
		{name: "anonymous cannot batch edit", updates: `{"status":2}`, auth: "none"},
		{name: "read scope cannot batch edit", updates: `{"status":2}`, auth: "read"},
		{name: "expired credential cannot batch edit", updates: `{"status":2}`, auth: "expired"},
		{name: "write scope can batch edit", updates: `{"status":2}`, auth: "write", success: true, wantStatus: 2, wantQuota: 125, wantUnlimited: true},
		{name: "disable preserves quotas and settings", updates: `{"status":2,"key":"forged","user_id":999,"used_quota":0}`, success: true, wantStatus: 2, wantQuota: 125, wantUnlimited: true},
		{name: "explicit zero and false persist", updates: `{"remain_quota":0,"unlimited_quota":false,"allow_user_quota_query":false,"allow_ips":"","model_limits_enabled":false,"model_limits":""}`, success: true, wantStatus: 1, wantQuota: 0},
		{name: "foreign ID rolls back entire batch", updates: `{"status":2}`, foreign: true},
		{name: "missing ID rolls back entire batch", updates: `{"status":2}`, missing: true},
		{name: "empty selection rejected", updates: `{"status":2}`, empty: true},
		{name: "oversized selection rejected", updates: `{"status":2}`, tooMany: true},
		{name: "empty patch rejected", updates: `{}`},
		{name: "unknown fields cannot transfer ownership", updates: `{"user_id":999,"key":"forged","used_quota":0}`},
		{name: "null field does not clear configuration", updates: `{"status":null}`},
		{name: "negative quota rejected", updates: `{"remain_quota":-1}`},
		{name: "overflow quota rejected", updates: `{"remain_quota":9223372036854775807}`},
		{name: "invalid status rejected", updates: `{"status":4}`},
		{name: "incomplete model restriction rejected", updates: `{"model_limits_enabled":false}`},
		{name: "incomplete routing rejected", updates: `{"group":"default"}`},
		{name: "ordinary routing clears Auto configuration", updates: `{"group":"default","auto_groups":[],"cross_group_retry":true,"group_route_config":"","group_route_sticky":true}`, routing: "ordinary", success: true, wantQuota: 125, wantUnlimited: true},
		{name: "Auto routing validates ordered overrides", updates: `{"group":"auto","auto_groups":["default"],"cross_group_retry":false,"group_route_config":"","group_route_sticky":false}`, routing: "auto", success: true, wantQuota: 125, wantUnlimited: true},
		{name: "manual routing clears incompatible Auto configuration", updates: `{"group":"auto","auto_groups":["default"],"cross_group_retry":true,"group_route_config":"[{\"group\":\"default\",\"priority\":1,\"cooldown_seconds\":60}]","group_route_sticky":true}`, routing: "manual", success: true, wantQuota: 125, wantUnlimited: true},
		{name: "unauthorized routing rejected", updates: `{"group":"private-group","auto_groups":[],"cross_group_retry":false,"group_route_config":"","group_route_sticky":false}`},
		{name: "simple content type rejected", updates: `{"status":2}`, contentType: "text/plain"},
		{name: "expired enable cannot partially enable batch", updates: `{"status":1}`, expired: true},
		{name: "exhausted enable cannot partially enable batch", updates: `{"status":1}`, exhausted: true},
		{name: "expiry repair and enable in one patch", updates: `{"status":1,"expired_time":-1}`, expired: true, success: true, wantStatus: 1, wantQuota: 125, wantUnlimited: true},
		{name: "quota repair and enable in one patch", updates: `{"status":1,"remain_quota":20}`, exhausted: true, success: true, wantStatus: 1, wantQuota: 20},
	} {
		t.Run("batch contract/"+tc.name, func(t *testing.T) {
			ips := "192.0.2.10"
			tokens := []model.Token{
				{UserId: userID, Key: fmt.Sprintf("batch-contract-%d-a", index), Name: "first", Status: 1, ExpiredTime: -1, RemainQuota: 125, UsedQuota: 35, UnlimitedQuota: true, AllowIps: &ips, ModelLimitsEnabled: true, ModelLimits: "gpt-test", AllowUserQuotaQuery: true, Group: "auto", CrossGroupRetry: true, AutoGroups: `["default"]`},
				{UserId: userID, Key: fmt.Sprintf("batch-contract-%d-b", index), Name: "second", Status: 2, ExpiredTime: -1, RemainQuota: 125, UsedQuota: 70, UnlimitedQuota: true, AllowIps: &ips, ModelLimitsEnabled: true, ModelLimits: "gpt-test", AllowUserQuotaQuery: true, Group: "auto", CrossGroupRetry: true, AutoGroups: `["default"]`},
			}
			if tc.expired {
				tokens[1].ExpiredTime = 1
				tokens[1].Status = 3
			}
			if tc.exhausted {
				tokens[1].RemainQuota = 0
				tokens[1].UnlimitedQuota = false
				tokens[1].Status = 4
				tokens[0].UnlimitedQuota = false
			}
			if tc.foreign {
				tokens[1].UserId = otherID
			}
			require.NoError(t, model.DB.Create(&tokens).Error)
			ids := []int{tokens[0].Id, tokens[1].Id, tokens[0].Id}
			if tc.missing {
				ids[1] = 99999999
			}
			if tc.empty {
				ids = []int{}
			}
			if tc.tooMany {
				ids = make([]int, 101)
				for i := range ids {
					ids[i] = tokens[0].Id
				}
			}
			body, err := common.Marshal(gin.H{"ids": ids, "updates": json.RawMessage(tc.updates)})
			require.NoError(t, err)
			request := httptest.NewRequest(http.MethodPut, "/api/token/batch", bytes.NewReader(body))
			credential := jwt
			switch tc.auth {
			case "none":
				credential = ""
			case "read":
				credential = reader
			case "write":
				credential = writer
			case "expired":
				credential = expired
			}
			if credential != "" {
				request.Header.Set("Authorization", "Bearer "+credential)
			}
			contentType := tc.contentType
			if contentType == "" {
				contentType = "application/json"
			}
			request.Header.Set("Content-Type", contentType)
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, request)
			response := decodeAPIResponse(t, recorder)
			require.Equal(t, tc.success, response.Success, recorder.Body.String())
			assert.NotContains(t, recorder.Body.String(), tokens[0].Key)
			assert.NotContains(t, recorder.Body.String(), tokens[1].Key)
			if tc.success {
				assert.JSONEq(t, `2`, string(response.Data))
			}
			for _, before := range tokens {
				var after model.Token
				require.NoError(t, model.DB.First(&after, before.Id).Error)
				expected := before
				if tc.success {
					if tc.name != "explicit zero and false persist" && tc.routing == "" {
						expected.Status = tc.wantStatus
					}
					expected.RemainQuota = tc.wantQuota
					expected.UnlimitedQuota = tc.wantUnlimited
					if tc.expired {
						expected.ExpiredTime = -1
					}
					switch tc.routing {
					case "ordinary":
						expected.Group = "default"
						expected.AutoGroups = ""
						expected.CrossGroupRetry = false
						expected.GroupRouteSticky = false
					case "auto":
						expected.CrossGroupRetry = false
					case "manual":
						expected.Group = ""
						expected.AutoGroups = ""
						expected.CrossGroupRetry = false
						expected.GroupRouteSticky = true
						expected.GroupRouteConfig = `[{"group":"default","priority":1,"cooldown_seconds":60}]`
					}

					if tc.name == "explicit zero and false persist" {
						empty := ""
						expected.AllowIps = &empty
						expected.AllowUserQuotaQuery = false
						expected.ModelLimitsEnabled = false
						expected.ModelLimits = ""
					}
				}
				assert.Equal(t, expected, after, "unselected fields and usage counters must remain unchanged")
			}
		})
	}
}

func TestUpdateTokenBatchInvalidatesCachedPermissions(t *testing.T) {
	for _, cacheAvailable := range []bool{true, false} {
		t.Run(fmt.Sprintf("cache_available=%v", cacheAvailable), func(t *testing.T) {
			previousDB, previousLogDB := model.DB, model.LOG_DB
			previousType, previousLogType := common.MainDatabaseType(), common.LogDatabaseType()
			previousRDB, previousEnabled := common.RDB, common.RedisEnabled
			t.Cleanup(func() {
				model.DB, model.LOG_DB = previousDB, previousLogDB
				common.SetDatabaseTypes(previousType, previousLogType)
				common.RDB, common.RedisEnabled = previousRDB, previousEnabled
			})
			db := setupTokenControllerTestDB(t)
			t.Setenv("LOG_SQL_DSN", "")
			require.NoError(t, model.InitLogDB())
			server := miniredis.RunT(t)
			client := redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1})
			common.RDB, common.RedisEnabled = client, true
			t.Cleanup(func() { require.NoError(t, client.Close()) })
			token := seedToken(t, db, 1, "cached-key", "batch-cached-permission")
			_, err := model.ValidateUserToken(token.Key)
			require.NoError(t, err, "key must authenticate before the mutation")
			if !cacheAvailable {
				server.Close()
			}
			ctx, recorder := newAuthenticatedContext(t, http.MethodPut, "/api/token/batch", gin.H{"ids": []int{token.Id}, "updates": gin.H{"status": common.TokenStatusDisabled}}, 1)
			UpdateTokenBatch(ctx)
			response := decodeAPIResponse(t, recorder)
			require.Equal(t, cacheAvailable, response.Success)
			if cacheAvailable {
				_, err = model.ValidateUserToken(token.Key)
				require.Error(t, err, "disabled keys must stop authenticating immediately")
			} else {
				var stored model.Token
				require.NoError(t, db.First(&stored, token.Id).Error)
				assert.Equal(t, common.TokenStatusEnabled, stored.Status, "cache failure must roll back the mutation")
			}
		})
	}
}

// verifyTokenRoutingTemplates exercises the API contract on every configured engine.
func verifyTokenRoutingTemplates(t *testing.T, router *gin.Engine, userID, otherID int, jwt string) {
	t.Helper()
	previous := operation_setting.CurrentSmartRoutingSetting()
	previousJSON, err := common.Marshal(previous.Templates)
	require.NoError(t, err)
	t.Cleanup(func() {
		require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"enabled": strconv.FormatBool(previous.Enabled), "templates": string(previousJSON)}))
	})
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"enabled": "true", "templates": `[{"id":"linked","name":"Linked","enabled":true,"group_routes":[{"group":"default","priority":1,"cooldown_seconds":60}],"group_route_sticky":true,"model_limits":["model-before"]}]`}))
	request := func(method, path, body, credential string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if credential != "" {
			req.Header.Set("Authorization", "Bearer "+credential)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		return response
	}
	created := request("POST", "/api/token/", `{"name":"template-created","routing_template_id":"linked","expired_time":-1,"unlimited_quota":true}`, jwt)
	require.True(t, decodeAPIResponse(t, created).Success, created.Body.String())
	var token model.Token
	require.NoError(t, model.DB.Where("name = ?", "template-created").First(&token).Error)
	assert.Equal(t, "linked", token.RoutingTemplateID)
	assert.Equal(t, "model-before", token.ModelLimits)
	invalid := request("POST", "/api/token/", `{"name":"template-invalid","routing_template_id":"missing","unlimited_quota":true}`, jwt)
	assert.False(t, decodeAPIResponse(t, invalid).Success)
	// Templates never bypass the caller's group access checks, at binding or relay time.
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"templates": `[{"id":"linked","name":"Linked","enabled":true,"group_routes":[{"group":"private-template-group","priority":1,"cooldown_seconds":60}]}]`}))
	deniedCreate := request("POST", "/api/token/", `{"name":"forbidden-template","routing_template_id":"linked","unlimited_quota":true}`, jwt)
	assert.False(t, decodeAPIResponse(t, deniedCreate).Success)
	deniedRelay := request("GET", "/template-relay", "", token.GetFullKey())
	assert.Equal(t, http.StatusForbidden, deniedRelay.Code, deniedRelay.Body.String())
	deniedModels, err := getTokenModels(&token)
	require.Error(t, err)
	assert.Nil(t, deniedModels)
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"templates": `[{"id":"linked","name":"Linked","enabled":true,"group_routes":[{"group":"default","priority":1,"cooldown_seconds":60}],"group_route_sticky":true,"model_limits":["model-before"]}]`}))
	// API credentials with a read scope cannot reveal secrets by switching selectors.
	reader, _ := createScopedAccessToken(t, userID, 0, "api_key:read")
	reveal, _ := createScopedAccessToken(t, userID, 0, "api_key:reveal")
	writer, _ := createScopedAccessToken(t, userID, 0, "api_key:write")
	expired, _ := createScopedAccessToken(t, userID, time.Now().Unix()-1, "api_key:reveal")
	for _, credential := range []string{"", reader, writer, expired} {
		response := request("POST", "/api/token/batch/keys", `{"routing_template_id":"linked"}`, credential)
		assert.GreaterOrEqual(t, response.Code, 400)
		assert.NotContains(t, response.Body.String(), token.Key)
	}
	foreign := seedToken(t, model.DB, otherID, "foreign-template-key", "foreign-template-secret")
	foreign.RoutingTemplateID = "linked"
	require.NoError(t, foreign.Update())
	removed := seedToken(t, model.DB, userID, "deleted-template-key", "deleted-template-secret")
	removed.RoutingTemplateID = "linked"
	require.NoError(t, removed.Update())
	require.NoError(t, removed.Delete())
	// More than a page and more than the ordinary batch selector's 100-ID limit.
	keys := make([]model.Token, 101)
	for i := range keys {
		keys[i] = model.Token{UserId: userID, Key: fmt.Sprintf("template-owned-%d", i), Name: "linked", RoutingTemplateID: "linked", UnlimitedQuota: true, ExpiredTime: -1}
	}
	require.NoError(t, model.DB.Create(&keys).Error)
	response := request("POST", "/api/token/batch/keys", `{"routing_template_id":"linked"}`, reveal)
	var result struct {
		Success bool `json:"success"`
		Data    struct {
			Keys map[int]string `json:"keys"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success, response.Body.String())
	assert.Len(t, result.Data.Keys, 102)
	assert.Equal(t, token.GetFullKey(), result.Data.Keys[token.Id])
	assert.NotContains(t, response.Body.String(), foreign.Key)
	assert.NotContains(t, response.Body.String(), removed.Key)
	assert.Contains(t, response.Header().Get("Cache-Control"), "no-store")
	var audit model.AuditLog
	require.NoError(t, model.LOG_DB.Where("request_id = ? AND action = ?", response.Header().Get(common.RequestIdKey), "token.key_view_batch").First(&audit).Error)
	encoded, err := common.Marshal(audit)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), token.Key)
	assert.NotContains(t, string(encoded), keys[0].Key)
	assert.True(t, audit.Success)
	for _, body := range []string{`{"routing_template_id":"linked","ids":[1]}`, `{"routing_template_id":"` + strings.Repeat("a", 65) + `"}`} {
		assert.False(t, decodeAPIResponse(t, request("POST", "/api/token/batch/keys", body, reveal)).Success)
	}
	// Updates are live and never overwrite counters or stored association.
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"templates": `[{"id":"linked","name":"Linked","enabled":true,"group_routes":[{"group":"default","priority":5,"cooldown_seconds":90}],"model_limits":["model-after"]}]`}))
	detail := request("GET", fmt.Sprintf("/api/token/%d", token.Id), "", jwt)
	assert.Contains(t, detail.Body.String(), "model-after")
	assert.NotContains(t, detail.Body.String(), "model-before")
	assert.NotContains(t, detail.Body.String(), token.Key)
	effective, err := model.ValidateUserToken(token.Key)
	require.NoError(t, err)
	assert.Equal(t, "model-after", effective.ModelLimits)
	assert.False(t, effective.GroupRouteSticky)
	assert.Equal(t, 5, effective.GetGroupRoutes()[0].Priority)
	// Older clients that omit the link retain it and cannot overwrite template fields.
	single := fmt.Sprintf(`{"id":%d,"name":"template-created","expired_time":-1,"unlimited_quota":true,"group":"private-template-group","model_limits":"forged"}`, token.Id)
	require.True(t, decodeAPIResponse(t, request("PUT", "/api/token/", single, jwt)).Success)
	require.NoError(t, model.DB.First(&token, token.Id).Error)
	assert.Equal(t, "linked", token.RoutingTemplateID)
	assert.Equal(t, "model-after", token.ModelLimits)
	patch := fmt.Sprintf(`{"ids":[%d],"updates":{"routing_template_id":"linked"}}`, token.Id)
	require.True(t, decodeAPIResponse(t, request("PUT", "/api/token/batch", patch, jwt)).Success)
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"enabled": "false"}))
	_, err = model.ValidateUserToken(token.Key)
	require.ErrorIs(t, err, model.ErrTokenInvalid)
	// Explicit detach remains possible while the template is unavailable.
	patch = fmt.Sprintf(`{"ids":[%d],"updates":{"routing_template_id":"","group":"default","auto_groups":[],"cross_group_retry":false,"group_route_config":"","group_route_sticky":false}}`, token.Id)
	require.True(t, decodeAPIResponse(t, request("PUT", "/api/token/batch", patch, jwt)).Success)
	effective, err = model.ValidateUserToken(token.Key)
	require.NoError(t, err)
	assert.Empty(t, effective.RoutingTemplateID)
	assert.Equal(t, "default", effective.Group)
	require.NoError(t, model.DB.Where("routing_template_id = ?", "linked").Delete(&model.Token{}).Error)
}

func TestRoutingTemplateUpdatesApplyToCachedKeys(t *testing.T) {
	db := setupTokenControllerTestDB(t)
	previousRDB, previousRedis := common.RDB, common.RedisEnabled
	previousSecret := common.SessionSecret
	previous := operation_setting.CurrentSmartRoutingSetting()
	previousJSON, err := common.Marshal(previous.Templates)
	require.NoError(t, err)
	t.Cleanup(func() {
		common.RDB, common.RedisEnabled, common.SessionSecret = previousRDB, previousRedis, previousSecret
		require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"enabled": strconv.FormatBool(previous.Enabled), "templates": string(previousJSON)}))
	})
	common.SessionSecret = "routing-template-cache-test"
	server := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: server.Addr()})
	t.Cleanup(func() { require.NoError(t, client.Close()) })
	common.RDB, common.RedisEnabled = client, true
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"enabled": "true", "templates": `[{"id":"cache","name":"Cache","enabled":true,"group_routes":[{"group":"default","priority":1,"cooldown_seconds":60}],"model_limits":["before"]}]`}))
	token := seedToken(t, db, 1, "cached-template", "cachedtemplatekey")
	token.RoutingTemplateID = "cache"
	require.NoError(t, token.Update())
	// Let the normal cache fence expire, then prove the warm hash survives edits.
	server.FastForward(11 * time.Second)
	for range 2 {
		effective, err := model.ValidateUserToken(token.Key)
		require.NoError(t, err)
		assert.Equal(t, "before", effective.ModelLimits)
	}
	cacheKey := "token:" + common.GenerateHMAC(token.Key)
	require.True(t, server.Exists(cacheKey))
	cachedBefore := server.HGet(cacheKey, "CacheMAC")
	require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"templates": `[{"id":"cache","name":"Cache","enabled":true,"group_routes":[{"group":"default","priority":9,"cooldown_seconds":30}],"group_route_sticky":true,"model_limits":["after"]}]`}))
	effective, err := model.ValidateUserToken(token.Key)
	require.NoError(t, err)
	assert.Equal(t, "after", effective.ModelLimits)
	assert.True(t, effective.GroupRouteSticky)
	assert.Equal(t, 9, effective.GetGroupRoutes()[0].Priority)
	assert.Equal(t, cachedBefore, server.HGet(cacheKey, "CacheMAC"), "template updates must work without per-key cache eviction")
	ctx, _ := newAuthenticatedContext(t, "GET", "/v1/models", nil, 1)
	require.NoError(t, middleware.SetupContextForToken(ctx, effective))
	value, _ := ctx.Get("token_model_limit")
	assert.Equal(t, map[string]bool{"after": true}, value)
	raw, err := model.GetTokenByKey(token.Key, false)
	require.NoError(t, err)
	assert.Empty(t, raw.ModelLimits, "request-local effective permissions must never pollute the raw cache")
	for _, templates := range []string{
		`[{"id":"cache","name":"Cache","enabled":false,"group_routes":[]}]`,
		`[]`,
	} {
		require.NoError(t, operation_setting.UpdateSmartRoutingSetting(map[string]string{"templates": templates}))
		_, err := model.ValidateUserToken(token.Key)
		require.ErrorIs(t, err, model.ErrTokenInvalid)
	}
}

// routingTemplateReleaseToken preserves the v2026.11.12 schema for upgrade verification.
type routingTemplateReleaseToken struct {
	Id                 int            `json:"id"`
	UserId             int            `json:"user_id" gorm:"index"`
	Key                string         `json:"key" gorm:"type:varchar(128);uniqueIndex"`
	Status             int            `json:"status" gorm:"default:1"`
	Name               string         `json:"name" gorm:"index" `
	CreatedTime        int64          `json:"created_time" gorm:"bigint"`
	AccessedTime       int64          `json:"accessed_time" gorm:"bigint"`
	ExpiredTime        int64          `json:"expired_time" gorm:"bigint;default:-1"` // -1 means never expired
	RemainQuota        int            `json:"remain_quota" gorm:"default:0"`
	UnlimitedQuota     bool           `json:"unlimited_quota"`
	ModelLimitsEnabled bool           `json:"model_limits_enabled"`
	ModelLimits        string         `json:"model_limits" gorm:"type:text"`
	AllowIps           *string        `json:"allow_ips" gorm:"default:''"`
	UsedQuota          int            `json:"used_quota" gorm:"default:0"` // used quota
	Group              string         `json:"group" gorm:"default:''"`
	CrossGroupRetry    bool           `json:"cross_group_retry"` // 跨分组重试，仅auto分组有效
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

func (routingTemplateReleaseToken) TableName() string { return "tokens" }

func verifyRoutingTemplateMigration(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.AutoMigrate(&routingTemplateReleaseToken{}))
	legacy := routingTemplateReleaseToken{UserId: 77, Key: "release-template-migration", Name: "release key", Status: 1, ExpiredTime: -1, RemainQuota: 127, UsedQuota: 33, Group: "default", ModelLimitsEnabled: true, ModelLimits: "release-model", GroupRouteConfig: `[{"group":"default","priority":1,"cooldown_seconds":60}]`, GroupRouteSticky: true, AllowUserQuotaQuery: true}
	require.NoError(t, db.Create(&legacy).Error)
	for range 2 {
		require.NoError(t, db.AutoMigrate(&model.Token{}))
	}
	var upgraded model.Token
	require.NoError(t, db.First(&upgraded, legacy.Id).Error)
	assert.Empty(t, upgraded.RoutingTemplateID, "existing keys retain independent routing")
	assert.Equal(t, legacy.Key, upgraded.Key)
	assert.Equal(t, legacy.GroupRouteConfig, upgraded.GroupRouteConfig)
	assert.Equal(t, legacy.ModelLimits, upgraded.ModelLimits)
	assert.Equal(t, legacy.RemainQuota, upgraded.RemainQuota)
	assert.Equal(t, legacy.UsedQuota, upgraded.UsedQuota)
	assert.True(t, upgraded.AllowUserQuotaQuery)
	assert.True(t, upgraded.GroupRouteSticky)
	require.True(t, db.Migrator().HasIndex(&model.Token{}, "Key"))
	duplicate := model.Token{UserId: 77, Key: legacy.Key, Name: "duplicate"}
	require.Error(t, db.Create(&duplicate).Error, "unique keys remain enforced after migration")
	upgraded.RoutingTemplateID = "persisted-template"
	require.NoError(t, db.Model(&upgraded).Update("routing_template_id", upgraded.RoutingTemplateID).Error)
	for range 2 {
		require.NoError(t, db.AutoMigrate(&model.Token{}))
	}
	var persisted model.Token
	require.NoError(t, db.First(&persisted, legacy.Id).Error)
	assert.Equal(t, "persisted-template", persisted.RoutingTemplateID)
	require.NoError(t, db.Unscoped().Delete(&persisted).Error)
}

// routingTemplateReleaseToken plus RoutingTemplateID is the tokens table in v2026.12.27.
type quotaReleaseToken struct {
	RoutingTemplateReleaseToken routingTemplateReleaseToken `gorm:"embedded"`
	RoutingTemplateID           string                      `gorm:"type:varchar(64);index"`
}

func (quotaReleaseToken) TableName() string { return "tokens" }

func TestTokenQuotaResetDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade_%t", dialect, upgrade), func(t *testing.T) {
				oldDB, oldLog := model.DB, model.LOG_DB
				oldMain, oldLogType, redis := common.MainDatabaseType(), common.LogDatabaseType(), common.RedisEnabled
				t.Cleanup(func() {
					model.DB, model.LOG_DB, common.RedisEnabled = oldDB, oldLog, redis
					common.SetDatabaseTypes(oldMain, oldLogType)
				})
				var db *gorm.DB
				if dialect == "sqlite" {
					db = openTokenControllerTestDB(t)
				} else {
					var managed *bool
					db, managed = openTokenControllerExternalDB(t, dialect, testdb.IsolatedDSN(t, dialect))
					*managed = true
				}
				if upgrade {
					require.NoError(t, db.AutoMigrate(&quotaReleaseToken{}))
					require.NoError(t, db.Create(&quotaReleaseToken{
						RoutingTemplateReleaseToken: routingTemplateReleaseToken{UserId: 8, Key: "before-reset", Status: 1, RemainQuota: 30, UsedQuota: 70, ExpiredTime: -1},
						RoutingTemplateID:           "original",
					}).Error)
				}
				for range 2 {
					require.NoError(t, db.AutoMigrate(&model.Token{}))
				}
				if upgrade {
					var legacy model.Token
					require.NoError(t, db.First(&legacy).Error)
					assert.Equal(t, "original", legacy.RoutingTemplateID)
					assert.Equal(t, 30, legacy.RemainQuota)
					assert.Equal(t, 70, legacy.UsedQuota)
					assert.Equal(t, "never", legacy.QuotaResetPeriod)
					assert.Zero(t, legacy.QuotaNextResetAt)
					assert.Zero(t, legacy.QuotaLimit)
					assert.True(t, db.Migrator().HasIndex(&model.Token{}, "RoutingTemplateID"))
					assert.True(t, db.Migrator().HasIndex(&model.Token{}, "Key"))
					require.Error(t, db.Create(&model.Token{Key: legacy.Key}).Error)
				}
				for _, status := range []int{common.TokenStatusExhausted, common.TokenStatusDisabled, common.TokenStatusExpired} {
					key := model.Token{UserId: 9, Key: fmt.Sprintf("quota-test-%d", status), Status: status, ExpiredTime: -1, QuotaLimit: 100,
						QuotaResetPeriod: "weekly", QuotaNextResetAt: 1, UsedQuota: 300}
					if status == common.TokenStatusExpired {
						key.ExpiredTime = 1
					}
					require.NoError(t, db.Create(&key).Error)
					row, err := model.GetTokenByIds(key.Id, key.UserId)
					require.NoError(t, err)
					assert.Equal(t, 100, row.RemainQuota)
					assert.Equal(t, 300, row.UsedQuota)
					require.Greater(t, row.QuotaNextResetAt, time.Now().Unix())
					assert.Equal(t, time.Monday, time.Unix(row.QuotaNextResetAt, 0).Weekday())
					if status != common.TokenStatusExhausted {
						assert.Equal(t, status, row.Status)
						_, err = model.ValidateUserToken(key.Key)
						assert.ErrorIs(t, err, model.ErrTokenInvalid)
						continue
					}
					assert.Equal(t, common.TokenStatusEnabled, row.Status)
					ok, err := model.TryReserveTokenQuota(key.Id, key.Key, 40, false)
					require.NoError(t, err)
					require.True(t, ok)
					second, err := model.ValidateUserToken(key.Key)
					require.NoError(t, err)
					assert.Equal(t, 60, second.RemainQuota)
					assert.Equal(t, 340, second.UsedQuota)
					assert.Equal(t, row.QuotaNextResetAt, second.QuotaNextResetAt)
				}
			})
		}
	}
}

func TestTokenQuotaResetSettings(t *testing.T) {
	configureTokenAutoGroupsTest(t, "5", `["default","vip"]`)
	user := setupTokenAutoGroupsControllerTest(t)
	payload := map[string]any{"name": "bot", "group": "default", "expired_time": -1, "remain_quota": 100, "quota_reset_period": "monthly", "quota_next_reset_at": 1}
	c, rec := newAuthenticatedContext(t, http.MethodPost, "/api/token/", payload, user.Id)
	AddToken(c)
	require.True(t, decodeAPIResponse(t, rec).Success)
	var key model.Token
	require.NoError(t, model.DB.First(&key).Error)
	require.Equal(t, 100, key.QuotaLimit)
	require.Greater(t, key.QuotaNextResetAt, time.Now().Unix())
	assert.Equal(t, 1, time.Unix(key.QuotaNextResetAt, 0).Day())
	require.NoError(t, model.DB.Model(&key).Updates(map[string]any{"remain_quota": 0, "used_quota": 100, "status": common.TokenStatusExhausted}).Error)
	payload["id"], payload["quota_limit"] = key.Id, 100
	update := func(owner int) tokenAPIResponse {
		c, rec := newAuthenticatedContext(t, http.MethodPut, "/api/token/", payload, owner)
		UpdateToken(c)
		return decodeAPIResponse(t, rec)
	}
	require.True(t, update(user.Id).Success)
	before, err := model.GetTokenByIds(key.Id, user.Id)
	require.NoError(t, err)
	assert.Zero(t, before.RemainQuota, "opening and saving must not refill a key")
	payload["reset_quota"] = true
	assert.False(t, update(user.Id+1).Success)
	payload["quota_reset_period"] = "hourly"
	assert.False(t, update(user.Id).Success)
	payload["quota_reset_period"] = "monthly"
	payload["quota_limit"] = maxTokenQuota() + 1
	assert.False(t, update(user.Id).Success)
	payload["quota_limit"] = 100
	require.True(t, update(user.Id).Success)
	after, err := model.GetTokenByIds(key.Id, user.Id)
	require.NoError(t, err)
	assert.Equal(t, 100, after.RemainQuota)
	assert.Equal(t, 100, after.UsedQuota)
	assert.Equal(t, key.QuotaNextResetAt, after.QuotaNextResetAt)
	assert.Equal(t, common.TokenStatusEnabled, after.Status)
	var owner model.User
	require.NoError(t, model.DB.First(&owner, user.Id).Error)
	assert.Equal(t, user.Quota, owner.Quota)
	payload["reset_quota"], payload["unlimited_quota"] = false, true
	require.True(t, update(user.Id).Success)
	after, err = model.GetTokenByIds(key.Id, user.Id)
	require.NoError(t, err)
	assert.Zero(t, after.QuotaNextResetAt)
	assert.Equal(t, "never", after.QuotaResetPeriod)
}
