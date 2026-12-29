package router

import (
	"bytes"
	"encoding/base64"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/qqbot"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// accessTokenExemptRoutes are /api routes that never reach dashboard
// authentication, so a personal access token has no rule to satisfy there.
var accessTokenExemptRoutes = []string{
	// Anonymous pages and setup.
	"GET /api/setup",
	"POST /api/setup",
	"GET /api/status",
	"GET /api/notice",
	"GET /api/user-agreement",
	"GET /api/privacy-policy",
	"GET /api/about",
	"GET /api/home_page_content",
	"GET /api/ratio_config",
	"GET /api/user/groups",

	// Anonymous account entry points.
	"GET /api/verification",
	"GET /api/reset_password",
	"POST /api/user/reset",
	"POST /api/user/register",
	"GET /api/user/login/encryption-key",
	"POST /api/user/login",
	"POST /api/user/login/2fa",
	"POST /api/user/login/verify",
	"POST /api/user/login/passkey/begin",
	"POST /api/user/login/passkey/finish",
	"POST /api/user/passkey/login/begin",
	"POST /api/user/passkey/login/finish",
	"GET /api/oauth/wechat",
	"GET /api/oauth/telegram/login",
	"GET /api/oauth/telegram/bind/:flow_token",

	// Browser session cookie endpoints.
	"POST /api/user/auth/refresh",
	"POST /api/user/auth/logout",

	// Payment callbacks.
	"POST /api/stripe/webhook",
	"POST /api/creem/webhook",
	"POST /api/waffo/webhook",
	"POST /api/waffo-pancake/webhook/:env",
	"GET /api/user/epay/notify",
	"POST /api/user/epay/notify",
	"GET /api/subscription/epay/notify",
	"POST /api/subscription/epay/notify",
	"GET /api/subscription/epay/return",
	"POST /api/subscription/epay/return",

	// Signed QQ Open Platform callback.
	"POST " + qqbot.WebhookPath,

	// Dedicated backend SSO credential; dashboard tokens are never accepted.
	"POST /api/sso/chatgpt2api/exchange",
	"POST /api/sso/chatgpt2api/session",
	"POST /api/sso/chatgpt2api/tokens",

	// API key authentication (TokenAuthReadOnly).
	"GET /api/usage/token/",
	"GET /api/log/token",
}

// accessTokenHelperRoutes are declared through handlePermissionRoute outside
// channelPermissionRoutes.
var accessTokenHelperRoutes = map[string]authz.Permission{
	"DELETE /api/status-monitor/intelligence/results/:task_id": authz.ChannelOperate,
	"GET /api/status-monitor/intelligence":                     authz.ChannelOperate,
	"PUT /api/status-monitor/intelligence":                     authz.ChannelOperate,
	"POST /api/status-monitor/intelligence/run":                authz.ChannelOperate,
	"GET /api/task_plugin_options":                             authz.TaskPluginBind,
	"GET /api/audit":                                           authz.AuditRead,
}

func newAccessTokenScopeTestEngine(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	bot := qqbot.NewRuntime("", "3001", nil, func() string { return "" })
	t.Cleanup(bot.Close)
	// A permission route that is also in the static table panics here.
	require.NotPanics(t, func() {
		SetApiRouter(engine)
		setQQBotRoutes(engine, bot)
		SetDashboardRouter(engine)
		SetRelayRouter(engine)
		SetTaskPluginProtocolRouter(engine)
		SetVideoRouter(engine)
		SetTaskRouter(engine)
	})
	return engine
}

func TestAccessTokenRouteRulesCoverEveryDashboardRoute(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	exempt := map[string]bool{}
	for _, key := range accessTokenExemptRoutes {
		exempt[key] = true
	}
	registered := map[string]bool{}
	panel := map[string]bool{}
	for _, route := range engine.Routes() {
		if !strings.HasPrefix(route.Path, "/api/") && !strings.HasPrefix(route.Path, "/pg/") {
			continue
		}
		key := route.Method + " " + route.Path
		registered[key] = true
		if !exempt[key] {
			panel[key] = true
		}
	}
	for _, key := range accessTokenExemptRoutes {
		assert.True(t, registered[key], "exempt route %s is no longer registered", key)
	}

	declared := map[string]int{}
	for _, key := range middleware.AccessTokenRouteRuleKeys() {
		declared[key]++
	}
	for key := range panel {
		assert.Equal(t, 1, declared[key], "panel route %s must be declared exactly once", key)
		if strings.Contains(key, " /api/animation-gallery") || strings.HasPrefix(key, "POST /pg/") {
			rule, ok := middleware.AccessTokenRouteRule(key)
			require.True(t, ok, key)
			assert.Equal(t, "session", rule.Kind(), key)
		}
	}
	for key := range declared {
		assert.True(t, panel[key], "declared route %s is not a registered panel route", key)
	}

	permissionRoutes := map[string]authz.Permission{}
	for _, route := range channelPermissionRoutes {
		permissionRoutes[route.method+" "+joinPaths("/api/channel", route.path)] = route.permission
	}
	for key, permission := range accessTokenHelperRoutes {
		permissionRoutes[key] = permission
	}
	for key, permission := range permissionRoutes {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, service.AccessTokenScopeOf(permission), rule.Scope(), key)
	}
	for _, key := range []string{"POST /api/user/topup/:id/refund", "DELETE /api/user/invoices/:id/file"} {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, "billing:write", rule.Scope(), "financial writes must require the billing write grant: %s", key)
	}
}

func TestDashboardUsageStatisticsRequireAdminReadAccess(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(
		&model.UserAccessToken{}, &model.AuditLog{}, &model.PerfMetric{},
		&model.QuotaData{}, &model.Model{}, &model.Vendor{},
	))
	model.InvalidatePricingCache()
	t.Cleanup(model.InvalidatePricingCache)
	engine := gin.New()
	SetApiRouter(engine)
	for _, tc := range []struct {
		name, scope string
		role, want  int
	}{
		{"guest", "", 0, http.StatusUnauthorized},
		{"member", "log:read", common.RoleCommonUser, http.StatusForbidden},
		{"admin-profile", "profile:read", common.RoleAdminUser, http.StatusForbidden},
		{"admin-log", "log:read", common.RoleAdminUser, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var authorization string
			if tc.role != 0 {
				user := model.User{Username: tc.name, AffCode: tc.name, Role: tc.role, Group: "default", Status: common.UserStatusEnabled}
				require.NoError(t, model.DB.Create(&user).Error)
				suffix, err := common.GenerateRandomCharsKey(43)
				require.NoError(t, err)
				raw := model.AccessTokenPrefix + suffix
				token := model.UserAccessToken{Name: tc.name, TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
				require.NoError(t, token.SetScopes([]string{tc.scope}))
				require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
				authorization = "Bearer " + raw
			}
			for _, path := range []string{"/api/data/perf-metrics/summary", "/api/models/square_usage"} {
				req := httptest.NewRequest(http.MethodGet, path, nil)
				if authorization != "" {
					req.Header.Set("Authorization", authorization)
				}
				recorder := httptest.NewRecorder()
				engine.ServeHTTP(recorder, req)
				assert.Equal(t, tc.want, recorder.Code, path)
				assert.Contains(t, recorder.Header().Get("Cache-Control"), "no-store", path)
			}
		})
	}
}

func TestModelDetectionRequiresDashboardSession(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}))
	engine := gin.New()
	SetApiRouter(engine)

	guest := httptest.NewRecorder()
	engine.ServeHTTP(guest, httptest.NewRequest(http.MethodPost, "/api/model-detection", nil))
	assert.Equal(t, http.StatusUnauthorized, guest.Code)
	assert.Contains(t, guest.Header().Get("Cache-Control"), "no-store")

	user := model.User{Username: "detector-pat", AffCode: "detector-pat", Role: common.RoleCommonUser, Group: "default", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(&user).Error)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "detector", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, token.SetScopes([]string{"profile:read"}))
	require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))

	request := httptest.NewRequest(http.MethodPost, "/api/model-detection", nil)
	request.Header.Set("Authorization", "Bearer "+raw)
	pat := httptest.NewRecorder()
	engine.ServeHTTP(pat, request)
	assert.Equal(t, http.StatusForbidden, pat.Code)
	assert.Contains(t, pat.Header().Get("Cache-Control"), "no-store")
	assert.NotContains(t, pat.Body.String(), raw)

	// Even a root-owned personal token cannot install executable code.
	require.NoError(t, model.DB.Model(&user).Update("role", common.RoleRootUser).Error)
	require.NoError(t, model.DB.AutoMigrate(&model.UserSession{}))
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		request := httptest.NewRequest(method, "/api/model-detection/cli", strings.NewReader(`{"version":"0.0.2"}`))
		request.Header.Set("Authorization", "Bearer "+raw)
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
	}
	for _, role := range []int{common.RoleCommonUser, common.RoleAdminUser, common.RoleRootUser} {
		account := model.User{Username: "cli-role-" + strconv.Itoa(role), AffCode: "cli-role-" + strconv.Itoa(role), Role: role, Group: "default", Status: common.UserStatusEnabled}
		require.NoError(t, model.DB.Create(&account).Error)
		bundle, err := service.CreateLoginSession(account.Id, "password", "127.0.0.1", "cli-test")
		require.NoError(t, err)
		request := httptest.NewRequest(http.MethodPost, "/api/model-detection/cli", strings.NewReader(`{"version":"0.0.2"}`))
		request.Header.Set("Authorization", "Bearer "+bundle.AccessToken)
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		if role == common.RoleRootUser {
			assert.Contains(t, recorder.Body.String(), "SECURITY_PROOF_REQUIRED")
		}
	}
}

func TestPlaygroundChatCompletionsKeepsGroupLocal(t *testing.T) {
	testPlaygroundStream(t, "chat/completions", constant.ChannelTypeOpenAI, map[string]any{
		"model": "gpt-4o", "stream": true, "messages": []map[string]string{{"role": "user", "content": "Moon"}},
	}, func(w http.ResponseWriter, body map[string]any) {
		assert.Contains(t, body, "messages")
		_, _ = w.Write([]byte(`data: {"id":"chatcmpl-scene","object":"chat.completion.chunk","model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"function renderScene(){}"}}]}

data: {"id":"chatcmpl-scene","object":"chat.completion.chunk","model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}

data: [DONE]

`))
	}, "chat.completion.chunk", "data: [DONE]")
}

func TestPlaygroundResponsesRequiresSessionAndRelaysNativeEvents(t *testing.T) {
	testPlaygroundStream(t, "responses", constant.ChannelTypeOpenAI, map[string]any{
		"model": "gpt-4o", "instructions": "Write a scene", "input": "Draw a moon", "stream": true,
	},
		func(w http.ResponseWriter, body map[string]any) {
			assert.Equal(t, "Write a scene", body["instructions"])
			assert.NotContains(t, body, "messages")
			_, _ = w.Write([]byte(
				"event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"function renderScene(){}\"}\n\n" +
					"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_scene\",\"status\":\"completed\",\"usage\":{\"input_tokens\":12,\"output_tokens\":5,\"total_tokens\":17}}}\n\n",
			))
		}, "event: response.output_text.delta\n", "event: response.completed\n")
}

func TestPlaygroundMessagesUsesSessionGroupAndNativeThinking(t *testing.T) {
	testPlaygroundStream(t, "messages", constant.ChannelTypeAnthropic, map[string]any{
		"model": "claude-opus-4-7", "system": "Write a scene", "stream": true, "max_tokens": 8192,
		"messages": []map[string]string{{"role": "user", "content": "Moon"}},
		"thinking": map[string]string{"type": "adaptive"}, "output_config": map[string]string{"effort": "high"},
	},
		func(w http.ResponseWriter, body map[string]any) {
			assert.Equal(t, "Write a scene", body["system"])
			assert.Equal(t, map[string]any{"type": "adaptive"}, body["thinking"])
			assert.Equal(t, map[string]any{"effort": "high"}, body["output_config"])
			assert.NotContains(t, body, "reasoning_effort")
			_, _ = w.Write([]byte(`event: message_start
data: {"type":"message_start","message":{"id":"msg_1","model":"claude-opus-4-7","role":"assistant","usage":{"input_tokens":10}}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"function renderScene(){}"}}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}

event: message_stop
data: {"type":"message_stop"}

`))
		}, "event: content_block_delta\n", "event: message_stop\n")
}

func testPlaygroundStream(t *testing.T, endpoint string, channelType int, payload map[string]any, respond func(http.ResponseWriter, map[string]any), delta, terminal string) {
	t.Helper()
	setupRelayRouterTestDB(t)
	require.NoError(t, i18n.Init())
	ratio_setting.InitRatioSettings()
	originalTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = originalTimeout })
	require.NoError(t, model.DB.AutoMigrate(
		&model.UserSession{}, &model.UserAccessToken{}, &model.AuditLog{},
		&model.Channel{}, &model.Log{}, &model.Option{}, &model.SystemTask{},
		&model.UserSubscription{}, &model.SubscriptionPreConsumeRecord{},
	))
	user := model.User{Username: "studio-user", AffCode: "studio-user", Role: common.RoleCommonUser, Group: "default", Status: common.UserStatusEnabled, Quota: 1000000}
	require.NoError(t, model.DB.Create(&user).Error)
	session, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "studio-test")
	require.NoError(t, err)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	pat := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "studio-pat", TokenHash: model.AccessTokenFingerprint(pat), TokenHint: model.AccessTokenHint(pat)}
	require.NoError(t, token.SetScopes([]string{"profile:read"}))
	require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))

	var upstreamCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := upstreamCalls.Add(1)
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, "/v1/"+endpoint, r.URL.Path)
		var body map[string]any
		if !assert.NoError(t, common.DecodeJson(r.Body, &body)) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		assert.Equal(t, true, body["stream"])
		assert.NotContains(t, body, "group")
		if call > 1 {
			assert.Equal(t, map[string]any{"group": "nested"}, body["metadata"])
		}
		if call == 2 {
			assert.Contains(t, r.Header.Get("Authorization")+r.Header.Get("X-Api-Key"), "studio-vip")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		respond(w, body)
	}))
	t.Cleanup(upstream.Close)
	channel := model.Channel{
		Name: "studio-" + endpoint, Type: channelType, Status: common.ChannelStatusEnabled,
		Group: "default", Models: payload["model"].(string), Key: "studio-fixture", BaseURL: &upstream.URL,
	}
	require.NoError(t, channel.Insert())
	vip := model.Channel{
		Name: "studio-vip-" + endpoint, Type: channelType, Status: common.ChannelStatusEnabled,
		Group: "vip", Models: payload["model"].(string), Key: "studio-vip", BaseURL: &upstream.URL,
	}
	vip.SetSetting(dto.ChannelSettings{PassThroughBodyEnabled: true})
	require.NoError(t, vip.Insert())
	service.InitHttpClient()
	engine := gin.New()
	SetRelayRouter(engine)

	serve := func(credential, group string) *httptest.ResponseRecorder {
		t.Helper()
		payload["group"] = group
		body, err := common.Marshal(payload)
		require.NoError(t, err)
		request := httptest.NewRequest(http.MethodPost, "/pg/"+endpoint, bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		if credential != "" {
			request.Header.Set("Authorization", "Bearer "+credential)
		}
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, request)
		return recorder
	}

	assert.Equal(t, http.StatusUnauthorized, serve("", "default").Code)
	assert.Equal(t, http.StatusForbidden, serve(pat, "default").Code)
	forbidden := serve(session.AccessToken, "inaccessible")
	assert.Equal(t, http.StatusForbidden, forbidden.Code, forbidden.Body.String())
	require.Zero(t, upstreamCalls.Load())

	response := serve(session.AccessToken, "default")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	assert.Contains(t, response.Header().Get("Content-Type"), "text/event-stream")
	assert.Contains(t, response.Body.String(), delta)
	assert.Contains(t, response.Body.String(), "function renderScene(){}")
	assert.Contains(t, response.Body.String(), terminal)
	assert.EqualValues(t, 1, upstreamCalls.Load())

	settings := model_setting.GetGlobalSettings()
	originalPassThrough := settings.PassThroughRequestEnabled
	t.Cleanup(func() { settings.PassThroughRequestEnabled = originalPassThrough })
	payload["metadata"] = map[string]string{"group": "nested"}
	for _, group := range []string{"vip", "default", ""} {
		settings.PassThroughRequestEnabled = group != "vip"
		response = serve(session.AccessToken, group)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		assert.Contains(t, response.Body.String(), terminal)
	}
	assert.EqualValues(t, 4, upstreamCalls.Load())

	revoked, err := model.RevokeUserSession(user.Id, session.Session.SID, "studio-test")
	require.NoError(t, err)
	require.True(t, revoked)
	assert.Equal(t, http.StatusUnauthorized, serve(session.AccessToken, "default").Code)
	assert.EqualValues(t, 4, upstreamCalls.Load())
}

func TestModelDetectionUsesAccountRelayAndSessionBoundSamples(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, i18n.Init())
	ratio_setting.InitRatioSettings()
	require.NoError(t, model.DB.AutoMigrate(
		&model.UserSession{}, &model.Channel{}, &model.Log{}, &model.Option{}, &model.SystemTask{},
		&model.UserSubscription{}, &model.SubscriptionPreConsumeRecord{},
	))
	sqlDB, err := model.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	user := model.User{Username: "detector-user", AffCode: "detector-user", Group: "default", Status: common.UserStatusEnabled, Quota: 1000000}
	require.NoError(t, model.DB.Create(&user).Error)
	first, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "fixture")
	require.NoError(t, err)
	second, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "fixture")
	require.NoError(t, err)

	var upstreamCalls atomic.Int32
	values := make([]string, 335)
	for i := range values {
		values[i] = strconv.Itoa(1 + (i/2*37)%155 + i%2*190)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		assert.Equal(t, service.ModelDetectionChatEndpoint, r.URL.Path)
		assert.Equal(t, "Bearer model-detection-upstream", r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Cookie"))
		payload, err := common.Marshal(map[string]any{
			"id": "detector-fixture", "object": "chat.completion", "model": "gpt-4o",
			"choices": []any{map[string]any{
				"index": 0, "message": map[string]string{"role": "assistant", "content": strings.Join(values, ", ")},
				"finish_reason": "stop",
			}},
			"usage": map[string]int{"prompt_tokens": 200, "completion_tokens": 335, "total_tokens": 535},
		})
		assert.NoError(t, err)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(payload)
	}))
	t.Cleanup(upstream.Close)
	baseURL := upstream.URL
	channel := model.Channel{
		Name: "detector-upstream", Type: constant.ChannelTypeOpenAI, Status: common.ChannelStatusEnabled,
		Group: "default", Models: "gpt-4o", Key: "model-detection-upstream", BaseURL: &baseURL,
	}
	require.NoError(t, channel.Insert())
	service.InitHttpClient()
	engine := gin.New()
	SetApiRouter(engine)

	serve := func(method, path, credential string, input *service.ModelDetectionRequest) *httptest.ResponseRecorder {
		t.Helper()
		var body []byte
		if input != nil {
			var err error
			body, err = common.Marshal(input)
			require.NoError(t, err)
		}
		request := httptest.NewRequest(method, path, strings.NewReader(string(body)))
		request.Header.Set("Authorization", "Bearer "+credential)
		request.Header.Set("Content-Type", "application/json")
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, request)
		return recorder
	}

	const path = "/api/model-detection"
	input := service.ModelDetectionRequest{
		Endpoint: service.ModelDetectionChatEndpoint, Group: "unavailable", Model: "gpt-4o",
		Mode: "detect", Stream: common.GetPointer(false),
	}
	forbidden := serve(http.MethodPost, path, first.AccessToken, &input)
	require.Equal(t, http.StatusForbidden, forbidden.Code, forbidden.Body.String())
	input.Group = "default"
	missing := serve(http.MethodPost, path, first.AccessToken, &input)
	require.Equal(t, http.StatusBadRequest, missing.Code, missing.Body.String())
	assert.Zero(t, upstreamCalls.Load())

	t.Run("prepared samples are bound to the session and successful probes use normal billing", func(t *testing.T) {
		executable := os.Getenv("MODEL_DETECTION_TEST_CLI_PATH")
		if executable == "" {
			t.Skip("set MODEL_DETECTION_TEST_CLI_PATH to the pinned fpd executable")
		}
		t.Setenv("MODEL_DETECTION_CLI_PATH", executable)
		preview := serve(http.MethodGet, path+"/challenges", first.AccessToken, nil)
		require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
		assert.Contains(t, preview.Header().Get("Cache-Control"), "no-store")
		var samples struct {
			Data struct {
				Token      string                            `json:"token"`
				Challenges []service.ModelDetectionChallenge `json:"challenges"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(preview.Body.Bytes(), &samples))
		require.Len(t, samples.Data.Challenges, 3)
		require.NotEmpty(t, samples.Data.Token)
		assert.Zero(t, upstreamCalls.Load())

		input.ChallengeToken = samples.Data.Token
		replayed := serve(http.MethodPost, path, second.AccessToken, &input)
		require.Equal(t, http.StatusBadRequest, replayed.Code, replayed.Body.String())
		input.ChallengeToken += "z"
		tampered := serve(http.MethodPost, path, first.AccessToken, &input)
		require.Equal(t, http.StatusBadRequest, tampered.Code, tampered.Body.String())
		expiredPayload, err := common.Marshal(map[string]any{"expires_at": 1, "challenges": samples.Data.Challenges})
		require.NoError(t, err)
		encoded := base64.RawURLEncoding.EncodeToString(expiredPayload)
		input.ChallengeToken = encoded + "." + common.GenerateHMACWithKey(
			[]byte(common.SessionSecret), "model-detection-challenges:"+first.Session.SID+":"+encoded,
		)
		expired := serve(http.MethodPost, path, first.AccessToken, &input)
		require.Equal(t, http.StatusBadRequest, expired.Code, expired.Body.String())
		assert.Zero(t, upstreamCalls.Load())

		input.ChallengeToken = samples.Data.Token
		t.Run("custom detection is separate from site groups and session bound", func(t *testing.T) {
			custom := input
			custom.APIURL, custom.APIKey, custom.Model = "https://detector.example/v1", "external-fixture-key", "external-model"
			mixed := serve(http.MethodPost, path, first.AccessToken, &custom)
			require.Equal(t, http.StatusBadRequest, mixed.Code)
			custom.Group = ""
			replayed := serve(http.MethodPost, path, second.AccessToken, &custom)
			require.Equal(t, http.StatusBadRequest, replayed.Code)
			custom.APIURL = "https://127.0.0.1/v1"
			blocked := serve(http.MethodPost, path, first.AccessToken, &custom)
			assert.Equal(t, http.StatusBadRequest, blocked.Code)
			assert.NotContains(t, blocked.Body.String(), custom.APIKey)
			assert.Zero(t, upstreamCalls.Load())
		})

		detected := serve(http.MethodPost, path, first.AccessToken, &input)
		require.Equal(t, http.StatusOK, detected.Code, detected.Body.String())
		var response struct {
			Success bool                         `json:"success"`
			Data    service.ModelDetectionResult `json:"data"`
		}
		require.NoError(t, common.Unmarshal(detected.Body.Bytes(), &response))
		assert.True(t, response.Success)
		assert.Zero(t, response.Data.UpstreamStatus)
		assert.EqualValues(t, 3, upstreamCalls.Load())
		after, err := model.GetUserById(user.Id, false)
		require.NoError(t, err)
		assert.Less(t, after.Quota, user.Quota)
		assert.NotContains(t, detected.Body.String(), first.AccessToken)
		assert.NotContains(t, detected.Body.String(), channel.Key)
	})
}

func TestAccessTokenCatalogCoversEveryPermission(t *testing.T) {
	catalog := service.AccessTokenCatalog(1, common.RoleRootUser)
	scopes := map[string]bool{}
	resources := map[string]int{}
	for _, group := range catalog {
		for _, resource := range group.Resources {
			resources[resource.Resource]++
			for _, action := range resource.Actions {
				scopes[resource.Resource+":"+action.Action] = true
			}
		}
	}
	for _, permission := range authz.AllPermissions() {
		assert.True(t, scopes[service.AccessTokenScopeOf(permission)], "root catalog lacks %s", service.AccessTokenScopeOf(permission))
	}
	for resource, count := range resources {
		assert.Equal(t, 1, count, "resource %s appears in more than one catalog entry", resource)
	}
}

func TestAccessTokenVerificationScopesAreAllListed(t *testing.T) {
	files, err := filepath.Glob("../service/*.go")
	require.NoError(t, err)
	fileSet := token.NewFileSet()
	var scopes []string
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(fileSet, file, nil, 0)
		require.NoError(t, err)
		for _, declaration := range parsed.Decls {
			general, ok := declaration.(*ast.GenDecl)
			if !ok || general.Tok != token.CONST {
				continue
			}
			for _, spec := range general.Specs {
				value := spec.(*ast.ValueSpec)
				for i, name := range value.Names {
					if !strings.HasPrefix(name.Name, "VerificationScope") || i >= len(value.Values) {
						continue
					}
					literal, ok := value.Values[i].(*ast.BasicLit)
					require.True(t, ok, name.Name)
					scope, err := strconv.Unquote(literal.Value)
					require.NoError(t, err)
					scopes = append(scopes, scope)
				}
			}
		}
	}
	require.NotEmpty(t, scopes)
	for _, scope := range scopes {
		_, listed := service.AccessTokenVerificationScope(scope)
		assert.True(t, listed, "verification scope %s has no access token rule", scope)
	}
}
