package controller

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/stripe/stripe-go/v81"
	"github.com/stripe/stripe-go/v81/webhook"
)

type refundTestTransport func(*http.Request) (*http.Response, error)

func (transport refundTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestStripeRefundRequiresCompletedProviderRefund(t *testing.T) {
	previousBackend, previousKey, previousSecret := stripe.GetBackend(stripe.APIBackend), stripe.Key, setting.StripeApiSecret
	t.Cleanup(func() {
		stripe.SetBackend(stripe.APIBackend, previousBackend)
		stripe.Key, setting.StripeApiSecret = previousKey, previousSecret
	})
	setting.StripeApiSecret = "sk_test_refund"
	for _, tc := range []struct {
		name, initial, current string
		lookupFailure          bool
		completed              bool
	}{
		{name: "completed", initial: "succeeded", completed: true},
		{name: "pending", initial: "pending", current: "pending"},
		{name: "failed", initial: "failed", current: "failed"},
		{name: "canceled", initial: "canceled", current: "canceled"},
		{name: "requires action", initial: "requires_action", current: "requires_action"},
		{name: "missing status"},
		{name: "idempotent retry after completion", initial: "pending", current: "succeeded", completed: true},
		{name: "status lookup failed", initial: "pending", lookupFailure: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var creations, lookups int
			transport := refundTestTransport(func(request *http.Request) (*http.Response, error) {
				body := ""
				status := http.StatusOK
				switch request.Method + " " + request.URL.Path {
				case "GET /v1/checkout/sessions":
					body = `{"object":"list","data":[{"id":"cs_refund","client_reference_id":"refund-order","payment_status":"paid","amount_total":200,"payment_intent":"pi_refund"}],"has_more":false}`
				case "POST /v1/refunds":
					creations++
					assert.Equal(t, "topup-refund-42", request.Header.Get("Idempotency-Key"))
					encoded, err := io.ReadAll(request.Body)
					require.NoError(t, err)
					form, err := url.ParseQuery(string(encoded))
					require.NoError(t, err)
					assert.Equal(t, "pi_refund", form.Get("payment_intent"))
					body = fmt.Sprintf(`{"id":"re_refund","status":%q}`, tc.initial)
				case "GET /v1/refunds/re_refund":
					lookups++
					body = fmt.Sprintf(`{"id":"re_refund","status":%q}`, tc.current)
					if tc.lookupFailure {
						status, body = http.StatusBadGateway, `{"error":{"type":"api_error","message":"unavailable"}}`
					}
				default:
					t.Fatalf("unexpected Stripe request: %s %s", request.Method, request.URL.Path)
				}
				return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
			})
			stripe.SetBackend(stripe.APIBackend, stripe.GetBackendWithConfig(stripe.APIBackend, &stripe.BackendConfig{
				HTTPClient: &http.Client{Transport: transport}, MaxNetworkRetries: stripe.Int64(0),
			}))
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/refund", nil)
			err := refundStripeTopUp(c, 42, &model.TopUp{Id: 42, TradeNo: "refund-order", Money: 2, CreateTime: 1000})
			if tc.completed {
				require.NoError(t, err)
			} else {
				require.Error(t, err, "unconfirmed refunds must not reach local quota settlement")
			}
			assert.Equal(t, 1, creations)
			if tc.initial == "succeeded" {
				assert.Zero(t, lookups)
			} else {
				assert.Equal(t, 1, lookups)
			}
		})
	}
}

func TestStripeRefundSyncOnlyAcceptsFullCompletedRefunds(t *testing.T) {
	previousBackend, previousKey, previousSecret := stripe.GetBackend(stripe.APIBackend), stripe.Key, setting.StripeApiSecret
	t.Cleanup(func() {
		stripe.SetBackend(stripe.APIBackend, previousBackend)
		stripe.Key, setting.StripeApiSecret = previousKey, previousSecret
	})
	setting.StripeApiSecret = "sk_test_refund"
	for _, tc := range []struct {
		name, refunds, tradeNo string
		checkout               *float64
		completed              bool
	}{
		{name: "completed", refunds: `[{"id":"re_1","amount":200,"status":"succeeded"}]`, completed: true},
		{name: "session-bound order", tradeNo: stripeTradeNo("cs_refund"), refunds: `[{"id":"re_1","amount":200,"status":"succeeded"}]`, completed: true},
		{name: "unrelated session cannot claim order by reference", tradeNo: stripeTradeNo("cs_other"), refunds: `[{"id":"re_1","amount":200,"status":"succeeded"}]`},
		{name: "snapshot in zero-decimal currency", checkout: new(200.0), tradeNo: stripeTradeNo("cs_refund"), refunds: `[{"id":"re_1","amount":200,"status":"succeeded"}]`, completed: true},
		{name: "different checkout amount", checkout: new(300.0), tradeNo: stripeTradeNo("cs_refund"), refunds: `[{"id":"re_1","amount":200,"status":"succeeded"}]`},
		{name: "partial", refunds: `[{"id":"re_1","amount":100,"status":"succeeded"}]`},
		{name: "pending", refunds: `[{"id":"re_1","amount":200,"status":"pending"}]`},
		{name: "absent", refunds: `[]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			transport := refundTestTransport(func(request *http.Request) (*http.Response, error) {
				assert.Equal(t, http.MethodGet, request.Method, "synchronization must not create a refund")
				body := ""
				switch request.URL.Path {
				case "/v1/checkout/sessions":
					reference := "refund-order"
					if tc.tradeNo != "" {
						reference = stripeTradeNo("cs_other")
					}
					body = fmt.Sprintf(`{"object":"list","data":[{"id":"cs_refund","client_reference_id":%q,"payment_status":"paid","amount_total":200,"payment_intent":"pi_refund"}],"has_more":false}`, reference)
					if tc.checkout != nil {
						body = strings.Replace(body, `"amount_total":`, `"currency":"jpy","amount_total":`, 1)
					}
				case "/v1/refunds":
					assert.Equal(t, "pi_refund", request.URL.Query().Get("payment_intent"))
					body = `{"object":"list","data":` + tc.refunds + `,"has_more":false}`
				default:
					t.Errorf("unexpected Stripe request: %s", request.URL.Path)
				}
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
			})
			stripe.SetBackend(stripe.APIBackend, stripe.GetBackendWithConfig(stripe.APIBackend, &stripe.BackendConfig{
				HTTPClient: &http.Client{Transport: transport}, MaxNetworkRetries: stripe.Int64(0),
			}))
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/refund?sync=true", nil)
			tradeNo := tc.tradeNo
			if tradeNo == "" {
				tradeNo = "refund-order"
			}
			err := refundStripeTopUp(ctx, 42, &model.TopUp{Id: 42, TradeNo: tradeNo, Money: 2, CheckoutMoney: tc.checkout, CreateTime: 1000})
			if tc.completed {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
			}
		})
	}
}

func confirmPaymentComplianceForTest(t *testing.T) {
	t.Helper()
	paymentSetting := operation_setting.GetPaymentSetting()
	originalConfirmed := paymentSetting.ComplianceConfirmed
	originalTermsVersion := paymentSetting.ComplianceTermsVersion
	t.Cleanup(func() {
		paymentSetting.ComplianceConfirmed = originalConfirmed
		paymentSetting.ComplianceTermsVersion = originalTermsVersion
	})
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
}

func TestStripeWebhookEnabledRequiresTopUpAndWebhookConfig(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	originalAPISecret := setting.StripeApiSecret
	originalWebhookSecret := setting.StripeWebhookSecret
	originalPriceID := setting.StripePriceId
	t.Cleanup(func() {
		setting.StripeApiSecret = originalAPISecret
		setting.StripeWebhookSecret = originalWebhookSecret
		setting.StripePriceId = originalPriceID
	})

	setting.StripeWebhookSecret = ""
	setting.StripeApiSecret = "sk_test_123"
	setting.StripePriceId = "price_123"
	require.False(t, isStripeWebhookEnabled())

	setting.StripeWebhookSecret = "whsec_test"
	require.True(t, isStripeWebhookEnabled())

	setting.StripePriceId = ""
	require.False(t, isStripeWebhookEnabled())
}

func TestCreemWebhookEnabledRequiresTopUpAndWebhookConfig(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	originalAPIKey := setting.CreemApiKey
	originalProducts := setting.CreemProducts
	originalWebhookSecret := setting.CreemWebhookSecret
	t.Cleanup(func() {
		setting.CreemApiKey = originalAPIKey
		setting.CreemProducts = originalProducts
		setting.CreemWebhookSecret = originalWebhookSecret
	})

	setting.CreemWebhookSecret = ""
	setting.CreemApiKey = "creem_api_key"
	setting.CreemProducts = `[{"productId":"prod_123"}]`
	require.False(t, isCreemWebhookEnabled())

	setting.CreemWebhookSecret = "creem_secret"
	require.True(t, isCreemWebhookEnabled())

	setting.CreemProducts = "[]"
	require.False(t, isCreemWebhookEnabled())
}

func TestWaffoWebhookEnabledRequiresTopUpAndWebhookConfig(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	originalEnabled := setting.WaffoEnabled
	originalSandbox := setting.WaffoSandbox
	originalAPIKey := setting.WaffoApiKey
	originalPrivateKey := setting.WaffoPrivateKey
	originalPublicCert := setting.WaffoPublicCert
	originalSandboxAPIKey := setting.WaffoSandboxApiKey
	originalSandboxPrivateKey := setting.WaffoSandboxPrivateKey
	originalSandboxPublicCert := setting.WaffoSandboxPublicCert
	t.Cleanup(func() {
		setting.WaffoEnabled = originalEnabled
		setting.WaffoSandbox = originalSandbox
		setting.WaffoApiKey = originalAPIKey
		setting.WaffoPrivateKey = originalPrivateKey
		setting.WaffoPublicCert = originalPublicCert
		setting.WaffoSandboxApiKey = originalSandboxAPIKey
		setting.WaffoSandboxPrivateKey = originalSandboxPrivateKey
		setting.WaffoSandboxPublicCert = originalSandboxPublicCert
	})

	setting.WaffoEnabled = true
	setting.WaffoSandbox = false
	setting.WaffoApiKey = ""
	setting.WaffoPrivateKey = "private"
	setting.WaffoPublicCert = "public"
	require.False(t, isWaffoWebhookEnabled())

	setting.WaffoApiKey = "api"
	require.True(t, isWaffoWebhookEnabled())

	setting.WaffoEnabled = false
	require.False(t, isWaffoWebhookEnabled())

	setting.WaffoEnabled = true
	setting.WaffoSandbox = true
	setting.WaffoSandboxApiKey = ""
	setting.WaffoSandboxPrivateKey = "sandbox_private"
	setting.WaffoSandboxPublicCert = "sandbox_public"
	require.False(t, isWaffoWebhookEnabled())

	setting.WaffoSandboxApiKey = "sandbox_api"
	require.True(t, isWaffoWebhookEnabled())
}

func TestWaffoPancakeWebhookEnabledRequiresTopUpAndWebhookConfig(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	originalMerchantID := setting.WaffoPancakeMerchantID
	originalPrivateKey := setting.WaffoPancakePrivateKey
	originalProductID := setting.WaffoPancakeProductID
	t.Cleanup(func() {
		setting.WaffoPancakeMerchantID = originalMerchantID
		setting.WaffoPancakePrivateKey = originalPrivateKey
		setting.WaffoPancakeProductID = originalProductID
	})

	// Presence of all three credentials enables the gateway. Webhook public
	// keys are bundled in the SDK and there is no separate Enabled toggle —
	// clear any of the three fields to disable.
	setting.WaffoPancakeMerchantID = ""
	setting.WaffoPancakePrivateKey = "private"
	setting.WaffoPancakeProductID = "product"
	require.False(t, isWaffoPancakeWebhookEnabled())

	setting.WaffoPancakeMerchantID = "merchant"
	require.True(t, isWaffoPancakeWebhookEnabled())

	setting.WaffoPancakeProductID = ""
	require.False(t, isWaffoPancakeWebhookEnabled())

	setting.WaffoPancakeProductID = "product"
	setting.WaffoPancakePrivateKey = ""
	require.False(t, isWaffoPancakeWebhookEnabled())
}

func TestEpayWebhookEnabledRequiresTopUpAndWebhookConfig(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	originalPayAddress := operation_setting.PayAddress
	originalEpayID := operation_setting.EpayId
	originalEpayKey := operation_setting.EpayKey
	originalPayMethods := operation_setting.PayMethods
	t.Cleanup(func() {
		operation_setting.PayAddress = originalPayAddress
		operation_setting.EpayId = originalEpayID
		operation_setting.EpayKey = originalEpayKey
		operation_setting.PayMethods = originalPayMethods
	})

	operation_setting.PayAddress = "https://pay.example.com"
	operation_setting.EpayId = "epay_id"
	operation_setting.EpayKey = ""
	operation_setting.PayMethods = []map[string]string{{"type": "alipay"}}
	require.False(t, isEpayWebhookEnabled())

	operation_setting.EpayKey = "epay_key"
	require.True(t, isEpayWebhookEnabled())

	operation_setting.PayMethods = nil
	require.False(t, isEpayWebhookEnabled())
}

func setupEpayCallbackTest(t *testing.T) {
	t.Helper()
	confirmPaymentComplianceForTest(t)
	originalPayAddress := operation_setting.PayAddress
	originalEpayID := operation_setting.EpayId
	originalEpayKey := operation_setting.EpayKey
	originalPayMethods := operation_setting.PayMethods
	originalServerAddress := system_setting.ServerAddress
	originalDB := model.DB
	t.Cleanup(func() {
		operation_setting.PayAddress = originalPayAddress
		operation_setting.EpayId = originalEpayID
		operation_setting.EpayKey = originalEpayKey
		operation_setting.PayMethods = originalPayMethods
		system_setting.ServerAddress = originalServerAddress
		model.DB = originalDB
	})
	operation_setting.PayAddress = "https://pay.example.com"
	operation_setting.EpayId = "epay_id"
	operation_setting.EpayKey = "test-key"
	operation_setting.PayMethods = []map[string]string{{"type": "alipay"}}
	system_setting.ServerAddress = "https://dashboard.example.com"
}

func TestEpayCallbacksVerifyBeforeSettlement(t *testing.T) {
	setupEpayCallbackTest(t)
	// Rejected callbacks and valid non-success events must never reach settlement.
	// A nil database makes an accidental attempt to settle fail the test.
	model.DB = nil
	require.True(t, isEpayWebhookEnabled())

	// Both ambiguous maps below had this same valid signing string in v0.0.4.
	// This must fail because of parameter ambiguity, not a mismatched signature.
	ambiguousSign := epay.MD5String("money=1.00&name=item&out_trade_no=other&out_trade_no=order&pid=epay_id&trade_status=TRADE_SUCCESS&type=alipay", "test-key")
	pendingSign := epay.MD5String("money=1.00&name=item%26other&out_trade_no=order&pid=epay_id&trade_status=WAIT_BUYER_PAY&type=alipay", "test-key")
	cases := []struct {
		name         string
		productName  string
		tradeNo      string
		status       string
		sign         string
		validPending bool
	}{
		{"separator in product name", "item&out_trade_no=other", "order", epay.StatusTradeSuccess, ambiguousSign, false},
		{"separator in order number", "item", "other&out_trade_no=order", epay.StatusTradeSuccess, ambiguousSign, false},
		{"invalid signature", "item", "order", epay.StatusTradeSuccess, "invalid", false},
		{"missing signature", "item", "order", epay.StatusTradeSuccess, "", false},
		{"valid pending with literal percent escape", "item%26other", "order", "WAIT_BUYER_PAY", pendingSign, true},
	}
	endpoints := []struct {
		name             string
		path             string
		handler          gin.HandlerFunc
		status           int
		rejectedBody     string
		pendingBody      string
		rejectedLocation string
		pendingLocation  string
	}{
		{
			name: "topup notify", path: "/api/user/epay/notify", handler: EpayNotify,
			status: http.StatusOK, rejectedBody: "fail", pendingBody: "success",
		},
		{
			name: "subscription notify", path: "/api/subscription/epay/notify", handler: SubscriptionEpayNotify,
			status: http.StatusOK, rejectedBody: "fail", pendingBody: "fail",
		},
		{
			name: "subscription return", path: "/api/subscription/epay/return", handler: SubscriptionEpayReturn,
			status:           http.StatusFound,
			rejectedLocation: "https://dashboard.example.com/wallet?pay=fail",
			pendingLocation:  "https://dashboard.example.com/wallet?pay=pending",
		},
	}
	router := gin.New()
	for _, endpoint := range endpoints {
		router.Any(endpoint.path, endpoint.handler)
	}
	for _, endpoint := range endpoints {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			for _, tc := range cases {
				t.Run(endpoint.name+"/"+method+"/"+tc.name, func(t *testing.T) {
					params := url.Values{
						"pid": {"epay_id"}, "type": {"alipay"}, "money": {"1.00"},
						"name": {tc.productName}, "out_trade_no": {tc.tradeNo},
						"trade_status": {tc.status}, "sign_type": {"MD5"},
					}
					if tc.sign != "" {
						params.Set("sign", tc.sign)
					}
					request := httptest.NewRequest(method, endpoint.path+"?"+params.Encode(), nil)
					if method == http.MethodPost {
						request = httptest.NewRequest(method, endpoint.path, strings.NewReader(params.Encode()))
						request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
					}
					recorder := httptest.NewRecorder()
					require.NotPanics(t, func() { router.ServeHTTP(recorder, request) })
					assert.Equal(t, endpoint.status, recorder.Code)
					wantBody, wantLocation := endpoint.rejectedBody, endpoint.rejectedLocation
					if tc.validPending {
						wantBody, wantLocation = endpoint.pendingBody, endpoint.pendingLocation
					}
					if wantBody != "" {
						assert.Equal(t, wantBody, recorder.Body.String())
					}
					assert.Equal(t, wantLocation, recorder.Header().Get("Location"))
				})
			}
		}
	}
}

func TestRefundEpayTopUpUsesConfiguredRefundEndpoint(t *testing.T) {
	originalPayAddress := operation_setting.PayAddress
	originalEpayID := operation_setting.EpayId
	originalEpayKey := operation_setting.EpayKey
	t.Cleanup(func() {
		operation_setting.PayAddress = originalPayAddress
		operation_setting.EpayId = originalEpayID
		operation_setting.EpayKey = originalEpayKey
	})

	for _, testCase := range []struct {
		name   string
		body   string
		status int
		want   bool
		retry  bool
	}{
		{name: "legacy success response", body: `{"code":0,"msg":"退款成功"}`, want: true},
		{name: "compatible success response", body: `{"code":1,"msg":"退款成功"}`, want: true},
		{name: "legacy success with refunded amount", body: `{"code":0,"msg":"退款成功！退款金额￥12.34","money":"12.34"}`, want: true},
		{name: "legacy partial refund", body: `{"code":0,"msg":"退款成功！退款金额￥1.00","money":"1.00"}`},
		{name: "success with mismatched amount", body: `{"code":0,"msg":"退款成功","money":"1.00"}`},
		{name: "rejected response", body: `{"code":1,"msg":"退款失败"}`, retry: true},
		{name: "negative success wording", body: `{"code":0,"msg":"退款不成功"}`, retry: true},
		{name: "rejected code", body: `{"code":-1,"msg":"余额不足"}`, retry: true},
		{name: "missing code", body: `{"msg":"退款成功"}`},
		{name: "accepted but not completed", body: `{"code":0,"msg":"退款申请成功"}`},
		{name: "unknown message", body: `{"code":1,"msg":"processing"}`},
		{name: "malformed response", body: `not json`},
		{name: "http error", status: http.StatusBadGateway, body: `{"code":0,"msg":"退款成功"}`},
		{name: "redirect is not followed", status: http.StatusTemporaryRedirect},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, "/gateway/api.php", r.URL.Path)
				if r.URL.Query().Get("act") == "order" {
					assert.Equal(t, http.MethodGet, r.Method)
					_, _ = io.WriteString(w, `{"code":1,"status":1}`)
					return
				}
				assert.Equal(t, "refund", r.URL.Query().Get("act"))
				assert.Equal(t, http.MethodPost, r.Method)
				assert.Empty(t, r.URL.Query().Get("key"))
				if !assert.NoError(t, r.ParseForm()) {
					return
				}
				assert.Equal(t, "epay-id", r.Form.Get("pid"))
				assert.Equal(t, "epay-secret", r.Form.Get("key"))
				assert.Equal(t, "merchant-order-1", r.Form.Get("out_trade_no"))
				assert.Equal(t, "12.34", r.Form.Get("money"))
				w.Header().Set("Content-Type", "application/json")
				if testCase.status != 0 {
					w.Header().Set("Location", "/must-not-follow")
					w.WriteHeader(testCase.status)
				}
				_, _ = io.WriteString(w, testCase.body)
			}))
			defer server.Close()
			operation_setting.PayAddress = server.URL + "/gateway"
			operation_setting.EpayId = "epay-id"
			operation_setting.EpayKey = "epay-secret"

			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/refund", nil)
			retry, err := refundEpayTopUp(ctx, &model.TopUp{
				Id: 1, TradeNo: "merchant-order-1", Money: 12.34,
			})
			assert.Equal(t, testCase.retry, retry)
			if testCase.want {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
			}
		})
	}

	operation_setting.PayAddress = "http://epay.example.com/gateway"
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/refund", nil)
	retry, err := refundEpayTopUp(ctx, &model.TopUp{Id: 2, TradeNo: "merchant-order-2", Money: 1})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "HTTPS")
	assert.True(t, retry)
}

func TestAdminEpayRefundDoesNotRepeatRemotePayment(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			previousDB, previousType := model.DB, common.MainDatabaseType()
			previousRedis := common.RedisEnabled
			previousAddress, previousID, previousKey := operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey
			dsn := os.Getenv("TEST_" + strings.ToUpper(dialect) + "_DSN")
			if dialect != "sqlite" && dsn == "" {
				t.Skip("database DSN is not configured")
			}
			db, _ := newAuditTestDatabase(t, dialect, dsn)
			versionQuery := "SELECT version()"
			if dialect == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(1)
			model.DB = db
			databaseType := common.DatabaseTypeSQLite
			if dialect == "mysql" {
				databaseType = common.DatabaseTypeMySQL
			} else if dialect == "postgres" {
				databaseType = common.DatabaseTypePostgreSQL
			}
			common.SetMainDatabaseType(databaseType)
			common.RedisEnabled = false
			operation_setting.EpayId, operation_setting.EpayKey = "1001", "test-key"
			t.Cleanup(func() {
				model.DB = previousDB
				common.SetMainDatabaseType(previousType)
				common.RedisEnabled = previousRedis
				operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey = previousAddress, previousID, previousKey
				assert.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.AutoMigrate(&model.User{}, &model.TopUp{}, &model.BillingTransaction{}))
			for index, tc := range []struct {
				name   string
				body   string
				status string
				quota  int
				sync   bool
			}{
				{name: "sync completed refund", body: `{"code":1,"status":2,"pid":"1001","out_trade_no":"sync completed refund","money":"2.00"}`, status: model.TopUpStatusRefunded, quota: 1000, sync: true},
				{name: "sync unconfirmed refund", body: `{"code":1,"status":1,"pid":"1001","out_trade_no":"sync unconfirmed refund","money":"2.00"}`, status: model.TopUpStatusRefundPending, quota: int(20*common.QuotaPerUnit) + 1000, sync: true},
				{name: "accepted refund confirmed by query", body: `{"code":0,"msg":"退款申请成功"}`, status: model.TopUpStatusRefunded, quota: 1000},
				{name: "completed refund", body: `{"code":0,"msg":"退款成功"}`, status: model.TopUpStatusRefunded, quota: 1000},
				{name: "ambiguous response", body: `{"code":0,"msg":"退款申请成功"}`, status: model.TopUpStatusRefundPending, quota: int(20*common.QuotaPerUnit) + 1000},
			} {
				t.Run(tc.name, func(t *testing.T) {
					user := &model.User{Username: fmt.Sprintf("refund-%d", index), Quota: int(20*common.QuotaPerUnit) + 1000, AffCode: fmt.Sprintf("rf%02d", index)}
					require.NoError(t, db.Create(user).Error)
					topUp := &model.TopUp{UserId: user.Id, Amount: 20, Money: 2, TradeNo: tc.name, PaymentProvider: model.PaymentProviderEpay, PaymentMethod: "alipay", Status: common.TopUpStatusSuccess}
					if tc.sync {
						topUp.Status = model.TopUpStatusRefundPending
					}
					require.NoError(t, db.Create(topUp).Error)
					var calls atomic.Int32
					server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if r.URL.Query().Get("act") == "refund" {
							calls.Add(1)
							assert.False(t, tc.sync, "status synchronization must never submit a refund")
						}
						if r.URL.Query().Get("act") == "order" && tc.name == "accepted refund confirmed by query" {
							_, _ = io.WriteString(w, `{"code":1,"status":2,"pid":1001,"out_trade_no":"accepted refund confirmed by query","money":"2.00"}`)
							return
						}
						_, _ = io.WriteString(w, tc.body)
					}))
					defer server.Close()
					operation_setting.PayAddress = server.URL
					for range 2 {
						recorder := httptest.NewRecorder()
						ctx, _ := gin.CreateTestContext(recorder)
						requestURL := "/refund"
						if tc.sync {
							requestURL += "?sync=true"
						}
						ctx.Request = httptest.NewRequest(http.MethodPost, requestURL, nil)
						ctx.Params = gin.Params{{Key: "id", Value: fmt.Sprint(topUp.Id)}}
						ctx.Set("id", 99)
						AdminRefundTopUp(ctx)
						assert.Equal(t, http.StatusOK, recorder.Code)
						var result struct {
							Success bool `json:"success"`
						}
						require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &result))
						assert.Equal(t, tc.status == model.TopUpStatusRefunded, result.Success)
					}
					if tc.sync {
						assert.Zero(t, calls.Load())
					} else {
						assert.EqualValues(t, 1, calls.Load())
					}
					require.NoError(t, db.First(topUp, topUp.Id).Error)
					assert.Equal(t, tc.status, topUp.Status)
					require.NoError(t, db.First(user, user.Id).Error)
					assert.Equal(t, tc.quota, user.Quota)
				})
			}
		})
	}
}

func TestQueryEpayRefundRequiresMatchingCompletedOrder(t *testing.T) {
	previousAddress, previousID, previousKey := operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey
	t.Cleanup(func() {
		operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey = previousAddress, previousID, previousKey
	})
	operation_setting.EpayId, operation_setting.EpayKey = "1001", "query-test-key"
	for _, tc := range []struct {
		name string
		body string
		ok   bool
	}{
		{name: "confirmed", body: `{"code":1,"status":2,"pid":1001,"out_trade_no":"order-1","money":"2.00","refundmoney":"2.00"}`, ok: true},
		{name: "numeric strings", body: `{"code":1,"status":"2","pid":"1001","out_trade_no":"order-1","money":2,"refundmoney":2}`, ok: true},
		{name: "still paid", body: `{"code":1,"status":1,"pid":1001,"out_trade_no":"order-1","money":"2.00"}`},
		{name: "wrong order", body: `{"code":1,"status":2,"pid":1001,"out_trade_no":"other","money":"2.00"}`},
		{name: "wrong merchant", body: `{"code":1,"status":2,"pid":1002,"out_trade_no":"order-1","money":"2.00"}`},
		{name: "wrong amount", body: `{"code":1,"status":2,"pid":1001,"out_trade_no":"order-1","money":"1.00"}`},
		{name: "partial refund", body: `{"code":1,"status":2,"pid":1001,"out_trade_no":"order-1","money":"2.00","refundmoney":"1.00"}`},
		{name: "Rainbow full refund omits partial refund amount", body: `{"code":1,"status":2,"pid":1001,"out_trade_no":"order-1","money":"2.00"}`, ok: true},
		{name: "missing confirmation", body: `{"code":1,"msg":"success"}`},
		{name: "failed query", body: `{"code":-1,"status":2,"pid":1001,"out_trade_no":"order-1","money":"2.00"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, http.MethodGet, r.Method)
				assert.Equal(t, "order", r.URL.Query().Get("act"))
				assert.Equal(t, "1001", r.URL.Query().Get("pid"))
				assert.Equal(t, "query-test-key", r.URL.Query().Get("key"))
				assert.Equal(t, "order-1", r.URL.Query().Get("out_trade_no"))
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			operation_setting.PayAddress = server.URL
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/refund?sync=true", nil)
			err := queryEpayTopUpRefund(ctx, &model.TopUp{Id: 1, TradeNo: "order-1", Money: 2})
			if tc.ok {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
			}
		})
	}
}

func TestStripePaidWebhookRetries(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	oldDB, oldLog, oldRedis := model.DB, model.LOG_DB, common.RedisEnabled
	oldType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
	oldKey, oldSecret, oldPrice := setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId
	oldQuota := common.QuotaPerUnit
	t.Cleanup(func() {
		model.DB, model.LOG_DB, common.RedisEnabled = oldDB, oldLog, oldRedis
		common.SetDatabaseTypes(oldType, oldLogType)
		setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId = oldKey, oldSecret, oldPrice
		common.QuotaPerUnit = oldQuota
		_ = model.PurgeSubscriptionPlanCache()
	})
	setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId = "sk_test_fixture", "whsec_fixture", "price_test"
	common.QuotaPerUnit = 500000
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.TopUp{}, &model.Log{}, &model.AffiliateReward{}, &model.Redemption{}, &model.BillingTransaction{}, &model.SubscriptionPlan{}, &model.SubscriptionOrder{}, &model.UserSubscription{}))
	u := model.User{Username: "stripe-test", Quota: 7}
	require.NoError(t, db.Create(&u).Error)
	plan := model.SubscriptionPlan{Title: "Test", PriceAmount: 2, Enabled: true, DurationUnit: "day", DurationValue: 1, TotalAmount: 5000}
	require.NoError(t, db.Create(&plan).Error)
	_ = model.PurgeSubscriptionPlanCache()

	deliver := func(session, eventType, status string, valid bool) int {
		body, err := common.Marshal(gin.H{"type": eventType, "data": gin.H{"object": gin.H{
			"id": session, "status": "complete", "payment_status": status, "customer": "cus_fixture", "amount_total": 200, "currency": "usd",
		}}})
		require.NoError(t, err)
		signature := "invalid"
		if valid {
			signed := webhook.GenerateTestSignedPayload(&webhook.UnsignedPayload{Payload: body, Secret: setting.StripeWebhookSecret})
			signature = signed.Header
		}
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/stripe/webhook", bytes.NewReader(body))
		c.Request.Header.Set("Stripe-Signature", signature)
		StripeWebhook(c)
		c.Writer.WriteHeaderNow()
		return w.Code
	}
	const completed = "checkout.session.completed"
	const asyncPaid = "checkout.session.async_payment_succeeded"
	topup := model.TopUp{UserId: u.Id, TradeNo: stripeTradeNo("cs_wallet"), Amount: 2, Money: 2, PaymentProvider: model.PaymentProviderStripe, PaymentMethod: model.PaymentMethodStripe, Status: common.TopUpStatusPending}
	require.NoError(t, topup.Insert())
	assert.Equal(t, http.StatusBadRequest, deliver("cs_wallet", completed, "paid", false))
	assert.Equal(t, http.StatusOK, deliver("cs_unrelated", completed, "paid", true))
	assert.Equal(t, http.StatusOK, deliver("cs_wallet", completed, "unpaid", true))
	require.NoError(t, db.First(&topup, topup.Id).Error)
	require.Equal(t, common.TopUpStatusPending, topup.Status)
	// A broken subscription lookup must not be treated as an absent subscription.
	require.NoError(t, db.Migrator().RenameTable("subscription_orders", "unavailable_orders"))
	assert.Equal(t, http.StatusServiceUnavailable, deliver("cs_wallet", completed, "paid", true))
	require.NoError(t, db.Migrator().RenameTable("unavailable_orders", "subscription_orders"))

	require.NoError(t, db.Exec("CREATE TRIGGER fail_credit BEFORE UPDATE OF quota ON users BEGIN SELECT RAISE(ABORT, 'credit failed'); END").Error)
	assert.Equal(t, http.StatusServiceUnavailable, deliver("cs_wallet", completed, "paid", true))
	require.NoError(t, db.First(&topup, topup.Id).Error)
	require.Equal(t, common.TopUpStatusPending, topup.Status)
	require.NoError(t, db.First(&u, u.Id).Error)
	assert.Equal(t, 7, u.Quota)
	require.NoError(t, db.Exec("DROP TRIGGER fail_credit").Error)
	assert.Equal(t, http.StatusOK, deliver("cs_wallet", completed, "paid", true))
	assert.Equal(t, http.StatusOK, deliver("cs_wallet", asyncPaid, "paid", true))
	require.NoError(t, db.First(&u, u.Id).Error)
	assert.Equal(t, 1000007, u.Quota)
	var logs int64
	require.NoError(t, db.Model(&model.Log{}).Where("user_id = ? AND type = ?", u.Id, model.LogTypeTopup).Count(&logs).Error)
	assert.Equal(t, int64(1), logs)

	sub := model.SubscriptionOrder{UserId: u.Id, PlanId: plan.Id, TradeNo: stripeTradeNo("cs_plan"), Money: 2, PaymentProvider: model.PaymentProviderStripe, PaymentMethod: model.PaymentMethodStripe, Status: common.TopUpStatusPending}
	require.NoError(t, sub.Insert())
	require.NoError(t, db.Exec("CREATE TRIGGER fail_plan BEFORE INSERT ON user_subscriptions BEGIN SELECT RAISE(ABORT, 'activation failed'); END").Error)
	assert.Equal(t, http.StatusServiceUnavailable, deliver("cs_plan", asyncPaid, "paid", true))
	require.NoError(t, db.First(&sub, sub.Id).Error)
	assert.Equal(t, common.TopUpStatusPending, sub.Status)
	require.NoError(t, db.Exec("DROP TRIGGER fail_plan").Error)
	for range 2 {
		assert.Equal(t, http.StatusOK, deliver("cs_plan", asyncPaid, "paid", true))
	}
	var count int64
	require.NoError(t, db.Model(&model.UserSubscription{}).Where("user_id = ? AND plan_id = ?", u.Id, plan.Id).Count(&count).Error)
	assert.Equal(t, int64(1), count)
}
