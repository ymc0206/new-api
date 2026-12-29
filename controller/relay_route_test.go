package controller

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	taskdto "github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestRelayRetriesStopAfterBusinessOutputOrCancellation(t *testing.T) {
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	oldCooldownSeconds := common.ChannelRouteCooldownSeconds
	common.ChannelRouteCooldownEnabled = true
	common.ChannelRouteCooldownSeconds = 60
	t.Cleanup(func() {
		common.ChannelRouteCooldownEnabled = oldRouteEnabled
		common.ChannelRouteCooldownSeconds = oldCooldownSeconds
	})
	err := types.NewErrorWithStatusCode(errors.New("upstream failed"), types.ErrorCodeBadResponseStatusCode, http.StatusBadGateway)
	for _, kind := range []string{"comment ping", "Claude ping", "chat", "Claude", "Responses", "cancelled"} {
		t.Run(kind, func(t *testing.T) {
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			helper.SetEventStreamHeaders(c)
			switch kind {
			case "comment ping":
				require.NoError(t, helper.PingData(c))
			case "Claude ping":
				require.NoError(t, helper.ClaudeData(c, dto.ClaudeResponse{Type: "ping"}))
			case "chat":
				require.NoError(t, helper.StringData(c, `{"choices":[{"delta":{"content":"hello"}}]}`))
			case "Claude":
				helper.ClaudeChunkData(c, dto.ClaudeResponse{Type: "content_block_delta"}, `{"type":"content_block_delta"}`)
			case "Responses":
				require.NoError(t, helper.ResponseChunkData(c, dto.ResponsesStreamResponse{Type: "response.output_text.delta"}, `{"delta":"hello"}`))
			case "cancelled":
				ctx, cancel := context.WithCancel(c.Request.Context())
				c.Request = c.Request.WithContext(ctx)
				cancel()
			}
			if kind == "comment ping" || kind == "Claude ping" {
				assert.True(t, shouldAttemptNextChannel(c, err, 2, true))
				return
			}
			assert.False(t, shouldRetry(c, err, 2))
			assert.False(t, shouldRetrySameChannel(c, err, 0))
			assert.False(t, shouldAttemptNextChannel(c, err, 2, true))
		})
	}
}

func TestShouldAttemptNextChannelKeepsRouteAndRetryMutuallyExclusive(t *testing.T) {
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	oldCooldownSeconds := common.ChannelRouteCooldownSeconds
	t.Cleanup(func() {
		common.ChannelRouteCooldownEnabled = oldRouteEnabled
		common.ChannelRouteCooldownSeconds = oldCooldownSeconds
	})

	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	err := types.NewErrorWithStatusCode(
		errors.New("channel unavailable"),
		types.ErrorCodeChannelInvalidKey,
		http.StatusInternalServerError,
	)

	common.ChannelRouteCooldownEnabled = false
	assert.True(t, shouldAttemptNextChannel(c, err, 1, false))
	assert.False(t, shouldAttemptNextChannel(c, err, 0, true))

	common.ChannelRouteCooldownEnabled = true
	common.ChannelRouteCooldownSeconds = 60
	assert.True(t, shouldAttemptNextChannel(c, err, 0, true))
	assert.False(t, shouldAttemptNextChannel(c, err, 10, false))
}

func TestShouldRetryRejectsContextWindowErrorWithRetryableStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
	err := types.WithOpenAIError(types.OpenAIError{
		Message: "Your input exceeds the context window of this model. Please adjust your input and try again.",
		Type:    "upstream_error",
	}, http.StatusBadGateway)

	assert.False(t, shouldRetry(c, err, 2))
}

func TestReloadChannelForRetryRestoresCompleteChannel(t *testing.T) {
	oldDB := model.DB
	oldMemoryCacheEnabled := common.MemoryCacheEnabled
	t.Cleanup(func() {
		model.DB = oldDB
		common.MemoryCacheEnabled = oldMemoryCacheEnabled
	})

	db, err := gorm.Open(sqlite.Open("file:relay_retry_channel?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Channel{}))
	model.DB = db
	common.MemoryCacheEnabled = false

	baseURL := "https://upstream.example"
	stored := &model.Channel{
		Type:    constant.ChannelTypeSub2API,
		Name:    "complete-channel",
		Key:     "secret-key",
		BaseURL: &baseURL,
		Status:  common.ChannelStatusEnabled,
	}
	require.NoError(t, db.Create(stored).Error)

	reloaded, apiErr := reloadChannelForRetry(&model.Channel{
		Id:   stored.Id,
		Type: stored.Type,
		Name: stored.Name,
	})
	require.Nil(t, apiErr)
	require.NotNil(t, reloaded)
	assert.Equal(t, baseURL, reloaded.GetBaseURL())
	assert.Equal(t, "secret-key", reloaded.Key)

	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
	require.Nil(t, middleware.SetupContextForSelectedChannel(c, reloaded, "gpt-test"))
	retryInfo := &relaycommon.RelayInfo{RequestURLPath: "/v1/responses"}
	retryInfo.InitChannelMeta(c)
	assert.Equal(t, baseURL, retryInfo.ChannelBaseUrl)
	assert.Equal(t, "secret-key", retryInfo.ApiKey)
	assert.Equal(t, "https://upstream.example/v1/responses", relaycommon.GetFullRequestURL(retryInfo.ChannelBaseUrl, retryInfo.RequestURLPath, retryInfo.ChannelType))
}

func TestTokenGroupRoutingDoesNotDependOnLegacyRetryBudget(t *testing.T) {
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	t.Cleanup(func() { common.ChannelRouteCooldownEnabled = oldRouteEnabled })
	common.ChannelRouteCooldownEnabled = false

	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	common.SetContextKey(c, constant.ContextKeyTokenGroupRoutes, []model.TokenGroupRoute{
		{Group: "primary", Priority: 2, CooldownSeconds: 60},
		{Group: "fallback", Priority: 1, CooldownSeconds: 60},
	})
	routeErr := types.NewErrorWithStatusCode(
		errors.New("upstream unavailable"),
		types.ErrorCodeChannelInvalidKey,
		http.StatusInternalServerError,
	)
	taskErr := &taskdto.TaskError{StatusCode: http.StatusInternalServerError}

	assert.True(t, hasManagedRouting(c))
	assert.True(t, shouldAttemptNextChannel(c, routeErr, 0, true))
	assert.False(t, shouldAttemptNextChannel(c, routeErr, 10, false))
	assert.True(t, shouldAttemptNextTaskChannel(c, 1, taskErr, 0, true, true))
	assert.False(t, shouldAttemptNextTaskChannel(c, 1, taskErr, 10, true, false))
}

func TestSetRelayResponseRequestIdReplacesUpstreamRequestId(t *testing.T) {
	err := types.NewOpenAIError(
		errors.New("upstream failed (request id: upstream-request-id)"),
		types.ErrorCodeBadResponse,
		http.StatusBadGateway,
	)

	setRelayResponseRequestId(err, "local-request-id")

	assert.Equal(t, "upstream failed (request id: local-request-id)", err.Error())
	assert.Equal(t, "upstream failed (request id: local-request-id)", err.ToOpenAIError().Message)
}

func TestWriteRelayErrorResponseAppliesCustomRuleBeforeJSON(t *testing.T) {
	current := operation_setting.GetErrorResponseSetting()
	original := *current
	original.Rules = append([]operation_setting.CustomErrorResponseRule(nil), current.Rules...)
	t.Cleanup(func() {
		*current = original
		operation_setting.RefreshErrorResponseSnapshot()
	})
	*current = operation_setting.ErrorResponseSetting{
		Enabled: true,
		Rules: []operation_setting.CustomErrorResponseRule{
			{
				Enabled:            true,
				StatusCodes:        "500",
				ResponseStatusCode: http.StatusTooManyRequests,
				ResponseMessage:    "服务繁忙",
			},
		},
	}
	operation_setting.RefreshErrorResponseSnapshot()

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
	apiErr := types.NewError(
		errors.New(`Post "https://internal.example/v1/responses?key=must-not-leak": EOF`),
		types.ErrorCodeDoRequestFailed,
		types.ErrOptionWithHideErrMsg("upstream error: do request failed"),
	)

	prepared := prepareRelayErrorResponse(c, apiErr, "local-id")
	writeRelayErrorResponse(c, nil, types.RelayFormatOpenAIResponses, apiErr, "local-id")

	assert.Same(t, apiErr, prepared.Err)
	assert.Equal(t, http.StatusTooManyRequests, recorder.Code)
	assert.Contains(t, recorder.Body.String(), "服务繁忙")
	assert.Contains(t, recorder.Body.String(), "local-id")
	assert.NotContains(t, recorder.Body.String(), "must-not-leak")
	logStatusCode, logContent := relayErrorLogDetails(c, apiErr)
	assert.Equal(t, http.StatusTooManyRequests, logStatusCode)
	assert.Contains(t, logContent, "服务繁忙")
	assert.NotContains(t, logContent, "must-not-leak")
}

func TestWriteRelayErrorResponseMasksOriginalWhenCustomRulePassesThroughMessage(t *testing.T) {
	current := operation_setting.GetErrorResponseSetting()
	originalSetting := *current
	originalSetting.Rules = append([]operation_setting.CustomErrorResponseRule(nil), current.Rules...)
	t.Cleanup(func() {
		*current = originalSetting
		operation_setting.RefreshErrorResponseSnapshot()
	})
	*current = operation_setting.ErrorResponseSetting{
		Enabled: true,
		Rules: []operation_setting.CustomErrorResponseRule{
			{
				Enabled:               true,
				StatusCodes:           "500",
				PassThroughStatusCode: true,
				PassThroughMessage:    true,
			},
		},
	}
	operation_setting.RefreshErrorResponseSnapshot()

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
	common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://upstream.example")
	rawMessage := `Post "https://upstream.example/v1/responses?key=diagnostic-key": EOF`
	apiErr := types.NewError(
		errors.New(rawMessage),
		types.ErrorCodeDoRequestFailed,
		types.ErrOptionWithHideErrMsg("upstream error: do request failed"),
	)

	writeRelayErrorResponse(c, nil, types.RelayFormatOpenAIResponses, apiErr, "local-id")

	assert.NotContains(t, recorder.Body.String(), "upstream.example")
	assert.NotContains(t, recorder.Body.String(), "diagnostic-key")
	assert.Contains(t, recorder.Body.String(), "Network connection failed or server not responding (request id: local-id)")
}

func TestWriteRelayErrorResponseMasksFinalOriginalTransportErrorForUser(t *testing.T) {
	current := operation_setting.GetErrorResponseSetting()
	originalSetting := *current
	originalSetting.Rules = append([]operation_setting.CustomErrorResponseRule(nil), current.Rules...)
	t.Cleanup(func() {
		*current = originalSetting
		operation_setting.RefreshErrorResponseSnapshot()
	})
	*current = operation_setting.ErrorResponseSetting{Enabled: false}
	operation_setting.RefreshErrorResponseSnapshot()

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
	common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://upstream.example")
	rawMessage := `Post "https://upstream.example/v1/responses?key=diagnostic-key": dial tcp 10.0.0.8:443: connection reset by peer`
	apiErr := types.NewError(
		errors.New(rawMessage),
		types.ErrorCodeDoRequestFailed,
		types.ErrOptionWithHideErrMsg("upstream error: do request failed"),
	)

	writeRelayErrorResponse(c, nil, types.RelayFormatOpenAIResponses, apiErr, "local-id")

	assert.Equal(t, http.StatusInternalServerError, recorder.Code)
	assert.NotContains(t, recorder.Body.String(), "connection reset by peer")
	assert.NotContains(t, recorder.Body.String(), "upstream.example")
	assert.NotContains(t, recorder.Body.String(), "diagnostic-key")
	assert.NotContains(t, recorder.Body.String(), "10.0.0.8")
	assert.Contains(t, recorder.Body.String(), "Network connection failed or server not responding (request id: local-id)")
}

func TestWriteRelayErrorResponseSeparatesResponsesDetailFromPolicy(t *testing.T) {
	current := operation_setting.GetErrorResponseSetting()
	original := *current
	t.Cleanup(func() {
		*current = original
		operation_setting.RefreshErrorResponseSnapshot()
	})
	*current = operation_setting.ErrorResponseSetting{
		Enabled: true,
		Rules: []operation_setting.CustomErrorResponseRule{{
			Enabled: true, MessageContains: "provider overloaded",
			ResponseStatusCode: http.StatusTooManyRequests, ResponseMessage: "try later",
		}},
	}
	operation_setting.RefreshErrorResponseSnapshot()

	for _, tc := range []struct {
		message string
		want    string
		status  int
	}{
		{"provider overloaded", "try later", http.StatusTooManyRequests},
		{"busy at https://private.example/v1 (request id: upstream-id)", "busy at", http.StatusInternalServerError},
	} {
		t.Run(tc.want, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://private.example")
			apiErr := types.NewOpenAIError(errors.New("responses stream error: error"), types.ErrorCodeBadResponse,
				http.StatusInternalServerError, types.ErrOptionWithClientDetail(types.OpenAIError{
					Code: string(types.ErrorCodeViolationFeeGrokCSAM), Message: tc.message, Param: "private.example",
				}))

			prepareRelayErrorResponse(c, apiErr, "local-id")
			status, logMessage := relayErrorLogDetails(c, apiErr)
			writeRelayErrorResponse(c, nil, types.RelayFormatOpenAI, apiErr, "local-id")

			assert.Equal(t, tc.status, recorder.Code)
			assert.Equal(t, tc.status, status)
			assert.Contains(t, recorder.Body.String(), "local-id")
			for _, message := range []string{logMessage, recorder.Body.String()} {
				assert.Contains(t, message, tc.want)
				assert.NotContains(t, message, "private.example")
				assert.NotContains(t, message, "upstream-id")
			}
			assert.Equal(t, http.StatusInternalServerError, apiErr.StatusCode)
			assert.Equal(t, types.ErrorCodeBadResponse, service.NormalizeViolationFeeError(apiErr).GetErrorCode())
			assert.False(t, types.IsSkipRetryError(apiErr))
		})
	}
}

func TestWriteRelayErrorResponseUsesSSEAfterHeadersCommitted(t *testing.T) {
	current := operation_setting.GetErrorResponseSetting()
	original := *current
	original.Rules = append([]operation_setting.CustomErrorResponseRule(nil), current.Rules...)
	t.Cleanup(func() {
		*current = original
		operation_setting.RefreshErrorResponseSnapshot()
	})
	*current = operation_setting.ErrorResponseSetting{
		Enabled: true,
		Rules: []operation_setting.CustomErrorResponseRule{
			{
				Enabled:            true,
				StatusCodes:        "502",
				ResponseStatusCode: http.StatusTooManyRequests,
				ResponseMessage:    "流式服务繁忙",
			},
		},
	}
	operation_setting.RefreshErrorResponseSnapshot()

	gin.SetMode(gin.TestMode)
	for _, format := range []types.RelayFormat{types.RelayFormatClaude, types.RelayFormatOpenAIResponses} {
		t.Run(string(format), func(t *testing.T) {
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodPost, "/stream", nil)
			helper.SetEventStreamHeaders(c)
			require.NoError(t, helper.PingData(c))
			apiErr := types.NewOpenAIError(errors.New("upstream stream failed"), types.ErrorCodeBadResponse, http.StatusBadGateway)

			writeRelayErrorResponse(c, nil, format, apiErr, "local-id")

			assert.Equal(t, http.StatusOK, recorder.Code)
			assert.Equal(t, "text/event-stream", recorder.Header().Get("Content-Type"))
			assert.Contains(t, recorder.Body.String(), "流式服务繁忙")
			assert.Contains(t, recorder.Body.String(), "local-id")
			assert.NotContains(t, recorder.Body.String(), "upstream stream failed")
			assert.NotContains(t, recorder.Body.String(), "}{")
			status, ok := common.GetContextKeyType[*relaycommon.StreamStatus](c, constant.ContextKeyResponseStreamStatus)
			require.True(t, ok)
			require.NotNil(t, status)
			assert.True(t, status.ResponseFailed())
			assert.Equal(t, http.StatusTooManyRequests, status.OutcomeSnapshot().ErrorStatus)
			if format == types.RelayFormatClaude {
				assert.Contains(t, recorder.Body.String(), "event: error\n")
				assert.NotContains(t, recorder.Body.String(), "data: [DONE]")
			} else {
				assert.Contains(t, recorder.Body.String(), "data: [DONE]")
				assert.NotContains(t, recorder.Body.String(), "event: error")
			}
		})
	}
}

func TestFormatRelayErrorLogContentStripsUpstreamRequestId(t *testing.T) {
	err := types.NewOpenAIError(
		errors.New("upstream failed (request_id: upstream-request-id)"),
		types.ErrorCodeBadResponse,
		http.StatusBadGateway,
	)

	assert.Equal(t, "status_code=502, upstream failed", formatRelayErrorLogContent(err))
}

func TestFormatRelayErrorLogContentKeepsFinalOriginalTransportError(t *testing.T) {
	rawMessage := `Post "https://upstream.example/v1/responses?key=diagnostic-key": EOF`
	err := types.NewError(
		errors.New(rawMessage),
		types.ErrorCodeDoRequestFailed,
		types.ErrOptionWithHideErrMsg("upstream error: do request failed"),
	)

	content := formatRelayErrorLogContent(err)
	assert.Contains(t, content, rawMessage)
	assert.NotContains(t, content, "***")
}

func TestShouldAttemptNextTaskChannelDoesNotRouteLockedChannel(t *testing.T) {
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	oldCooldownSeconds := common.ChannelRouteCooldownSeconds
	t.Cleanup(func() {
		common.ChannelRouteCooldownEnabled = oldRouteEnabled
		common.ChannelRouteCooldownSeconds = oldCooldownSeconds
	})
	common.ChannelRouteCooldownEnabled = true
	common.ChannelRouteCooldownSeconds = 60

	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	taskErr := &taskdto.TaskError{StatusCode: http.StatusInternalServerError}

	assert.True(t, shouldAttemptNextTaskChannel(c, 1, taskErr, 0, true, true))
	assert.False(t, shouldAttemptNextTaskChannel(c, 1, taskErr, 10, true, false))
	assert.False(t, shouldAttemptNextTaskChannel(c, 1, taskErr, 10, false, true))
}

func TestProcessChannelErrorStopsWhenGroupExcludesNextChannel(t *testing.T) {
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	oldExclusions := setting.ChannelRouteGroupExclusions2JSONString()
	t.Cleanup(func() {
		common.ChannelRouteCooldownEnabled = oldRouteEnabled
		require.NoError(t, setting.UpdateChannelRouteGroupExclusionsByJSONString(oldExclusions))
	})
	common.ChannelRouteCooldownEnabled = true
	require.NoError(t, setting.UpdateChannelRouteGroupExclusionsByJSONString(`{"image-group":"next_channel"}`))

	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	common.SetContextKey(c, constant.ContextKeyChannelRouteGroup, "image-group")

	routeAdvanced := processChannelError(c, types.ChannelError{
		ChannelId: 1,
		AutoBan:   false,
	}, types.NewOpenAIError(errors.New("upstream unavailable"), types.ErrorCodeBadResponse, http.StatusInternalServerError))

	assert.False(t, routeAdvanced)
}

func TestChannelAndTokenGroupRoutesAdvanceTogether(t *testing.T) {
	const (
		tokenID       = 71001
		primaryID     = 71002
		fallbackID    = 71003
		primaryGroup  = "relay-route-primary"
		fallbackGroup = "relay-route-fallback"
		modelName     = "relay-route-model"
		requestPath   = "/v1/chat/completions"
	)

	oldDB := model.DB
	oldLogDB := model.LOG_DB
	oldRedisEnabled := common.RedisEnabled
	oldMemoryCacheEnabled := common.MemoryCacheEnabled
	oldRouteEnabled := common.ChannelRouteCooldownEnabled
	oldRouteCooldown := common.ChannelRouteCooldownSeconds
	oldMainDatabaseType := common.MainDatabaseType()
	oldLogDatabaseType := common.LogDatabaseType()

	common.RedisEnabled = false
	common.MemoryCacheEnabled = true
	common.ChannelRouteCooldownEnabled = true
	common.ChannelRouteCooldownSeconds = 60
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)

	db, err := gorm.Open(sqlite.Open("file:relay_route_group_fallback?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	model.DB = db
	model.LOG_DB = db
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.Ability{}))

	t.Cleanup(func() {
		service.ClearChannelRouteCooldown(primaryGroup, primaryID)
		service.ClearTokenGroupRouteCooldown(tokenID, primaryGroup, modelName, requestPath)
		service.ClearTokenGroupRouteCooldown(tokenID, fallbackGroup, modelName, requestPath)
		model.DB = oldDB
		model.LOG_DB = oldLogDB
		common.RedisEnabled = oldRedisEnabled
		common.MemoryCacheEnabled = oldMemoryCacheEnabled
		common.ChannelRouteCooldownEnabled = oldRouteEnabled
		common.ChannelRouteCooldownSeconds = oldRouteCooldown
		common.SetDatabaseTypes(oldMainDatabaseType, oldLogDatabaseType)
		if oldMemoryCacheEnabled && oldDB != nil {
			model.InitChannelCache()
		}
		sqlDB, dbErr := db.DB()
		if dbErr == nil {
			_ = sqlDB.Close()
		}
	})

	priority := int64(1)
	weight := uint(0)
	for _, candidate := range []struct {
		id    int
		group string
	}{
		{id: primaryID, group: primaryGroup},
		{id: fallbackID, group: fallbackGroup},
	} {
		require.NoError(t, db.Create(&model.Channel{
			Id:       candidate.id,
			Type:     constant.ChannelTypeOpenAI,
			Key:      "sk-test",
			Status:   common.ChannelStatusEnabled,
			Name:     candidate.group,
			Group:    candidate.group,
			Models:   modelName,
			Priority: &priority,
			Weight:   &weight,
		}).Error)
		require.NoError(t, db.Create(&model.Ability{
			Group:     candidate.group,
			Model:     modelName,
			ChannelId: candidate.id,
			Enabled:   true,
			Priority:  &priority,
			Weight:    weight,
		}).Error)
	}
	model.InitChannelCache()

	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, requestPath, nil)
	common.SetContextKey(c, constant.ContextKeyTokenId, tokenID)
	common.SetContextKey(c, constant.ContextKeyTokenGroupRoutes, []model.TokenGroupRoute{
		{Group: primaryGroup, Priority: 2, CooldownSeconds: 60},
		{Group: fallbackGroup, Priority: 1, CooldownSeconds: 60},
	})
	retry := 0
	retryParam := &service.RetryParam{
		Ctx:         c,
		TokenGroup:  "default",
		ModelName:   modelName,
		RequestPath: requestPath,
		Retry:       &retry,
	}

	channel, group, err := service.CacheGetRandomSatisfiedChannel(retryParam)
	require.NoError(t, err)
	require.NotNil(t, channel)
	require.Equal(t, primaryID, channel.Id)
	require.Equal(t, primaryGroup, group)

	routeErr := types.NewErrorWithStatusCode(
		errors.New("upstream unavailable"),
		types.ErrorCodeChannelInvalidKey,
		http.StatusInternalServerError,
	)
	routeAdvanced := processChannelError(c, *types.NewChannelError(
		channel.Id,
		channel.Type,
		channel.Name,
		false,
		"",
		false,
	), routeErr)

	assert.True(t, routeAdvanced)
	assert.False(t, service.IsChannelRouteFrozen(primaryGroup, primaryID, common.GetTimestamp()))
	assert.True(t, service.IsTokenGroupRouteFrozen(tokenID, primaryGroup, modelName, requestPath, common.GetTimestamp()))
	assert.True(t, shouldAttemptNextChannel(c, routeErr, 0, routeAdvanced))
	assert.True(t, shouldAttemptNextTaskChannel(
		c,
		channel.Id,
		&taskdto.TaskError{StatusCode: http.StatusInternalServerError},
		0,
		routeAdvanced,
		true,
	))

	channel, group, err = service.CacheGetRandomSatisfiedChannel(retryParam)
	require.NoError(t, err)
	require.NotNil(t, channel)
	assert.Equal(t, fallbackID, channel.Id)
	assert.Equal(t, fallbackGroup, group)

	service.ClearTokenGroupRouteCooldown(tokenID, primaryGroup, modelName, requestPath)
	common.ChannelRouteCooldownEnabled = false
	routeOnlyContext, _ := gin.CreateTestContext(httptest.NewRecorder())
	routeOnlyContext.Request = httptest.NewRequest(http.MethodPost, requestPath, nil)
	common.SetContextKey(routeOnlyContext, constant.ContextKeyTokenId, tokenID)
	common.SetContextKey(routeOnlyContext, constant.ContextKeyTokenGroupRoutes, []model.TokenGroupRoute{
		{Group: primaryGroup, Priority: 2, CooldownSeconds: 60},
		{Group: fallbackGroup, Priority: 1, CooldownSeconds: 60},
	})
	routeOnlyRetry := 0
	routeOnlyParam := &service.RetryParam{
		Ctx:         routeOnlyContext,
		TokenGroup:  "default",
		ModelName:   modelName,
		RequestPath: requestPath,
		Retry:       &routeOnlyRetry,
	}

	channel, group, err = service.CacheGetRandomSatisfiedChannel(routeOnlyParam)
	require.NoError(t, err)
	require.NotNil(t, channel)
	require.Equal(t, primaryID, channel.Id)
	require.Equal(t, primaryGroup, group)

	routeAdvanced = processChannelError(routeOnlyContext, *types.NewChannelError(
		channel.Id,
		channel.Type,
		channel.Name,
		false,
		"",
		false,
	), routeErr)
	assert.True(t, routeAdvanced)
	assert.True(t, shouldAttemptNextChannel(routeOnlyContext, routeErr, 0, routeAdvanced))
	assert.True(t, service.IsTokenGroupRouteFrozen(tokenID, primaryGroup, modelName, requestPath, common.GetTimestamp()))

	channel, group, err = service.CacheGetRandomSatisfiedChannel(routeOnlyParam)
	require.NoError(t, err)
	require.NotNil(t, channel)
	assert.Equal(t, fallbackID, channel.Id)
	assert.Equal(t, fallbackGroup, group)
}

func TestIsSuccessfulStreamResult(t *testing.T) {
	assert.True(t, isSuccessfulStreamResult(nil))

	done := relaycommon.NewStreamStatus()
	done.SetEndReason(relaycommon.StreamEndReasonDone, nil)
	assert.True(t, isSuccessfulStreamResult(done))

	eof := relaycommon.NewStreamStatus()
	eof.SetEndReason(relaycommon.StreamEndReasonEOF, nil)
	assert.True(t, isSuccessfulStreamResult(eof))

	handlerStop := relaycommon.NewStreamStatus()
	handlerStop.SetEndReason(relaycommon.StreamEndReasonHandlerStop, errors.New("downstream write failed"))
	handlerStop.RecordError("downstream write failed")
	assert.False(t, isSuccessfulStreamResult(handlerStop))

	doneWithErrors := relaycommon.NewStreamStatus()
	doneWithErrors.SetEndReason(relaycommon.StreamEndReasonDone, nil)
	doneWithErrors.RecordError("invalid intermediate event")
	assert.False(t, isSuccessfulStreamResult(doneWithErrors))

	clientGone := relaycommon.NewStreamStatus()
	clientGone.SetEndReason(relaycommon.StreamEndReasonClientGone, context.Canceled)
	assert.False(t, isSuccessfulStreamResult(clientGone))
}
