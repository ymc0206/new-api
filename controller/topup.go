package controller

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/gin-gonic/gin"
	"github.com/samber/lo"
	"github.com/shopspring/decimal"
)

func inviteRechargeRebateRatio() float64 {
	inviteRechargeRebateRatio := common.InviteRechargeRebateRatio
	if math.IsNaN(inviteRechargeRebateRatio) || math.IsInf(inviteRechargeRebateRatio, 0) || inviteRechargeRebateRatio <= 0 {
		return 0
	}
	return inviteRechargeRebateRatio
}

func GetTopUpInfo(c *gin.Context) {
	complianceConfirmed := operation_setting.IsPaymentComplianceConfirmed()
	rebateRatio := inviteRechargeRebateRatio()

	// 获取支付方式
	payMethods := slices.Clone(operation_setting.PayMethods)
	stripeMin := minimumTopUp(setting.StripeMinTopUp)
	if !complianceConfirmed {
		payMethods = []map[string]string{}
	}

	// 如果启用了 Stripe 支付，添加到支付方法列表
	if isStripeTopUpEnabled() {
		// 检查是否已经包含 Stripe
		hasStripe := false
		for i, method := range payMethods {
			if method["type"] == model.PaymentMethodStripe {
				configured, err := strconv.ParseInt(method["min_topup"], 10, 64)
				if err != nil || configured < stripeMin {
					payMethods[i] = maps.Clone(method)
					payMethods[i]["min_topup"] = strconv.FormatInt(stripeMin, 10)
				}
				hasStripe = true
				break
			}
		}

		if !hasStripe {
			stripeMethod := map[string]string{
				"name":      "Stripe",
				"type":      "stripe",
				"color":     "rgba(var(--semi-purple-5), 1)",
				"min_topup": strconv.FormatInt(stripeMin, 10),
			}
			payMethods = append(payMethods, stripeMethod)
		}
	}

	// Waffo Pancake displayed above the legacy Waffo gateway.
	enableWaffoPancake := isWaffoPancakeTopUpEnabled()
	if enableWaffoPancake {
		hasWaffoPancake := false
		for _, method := range payMethods {
			if method["type"] == model.PaymentMethodWaffoPancake {
				hasWaffoPancake = true
				break
			}
		}

		if !hasWaffoPancake {
			payMethods = append(payMethods, map[string]string{
				"name":      "Waffo Pancake",
				"type":      model.PaymentMethodWaffoPancake,
				"color":     "rgba(var(--semi-orange-5), 1)",
				"min_topup": strconv.Itoa(setting.WaffoPancakeMinTopUp),
			})
		}
	}

	// 如果启用了 Waffo 支付，添加到支付方法列表
	enableWaffo := isWaffoTopUpEnabled()
	if enableWaffo {
		hasWaffo := false
		for _, method := range payMethods {
			if method["type"] == model.PaymentMethodWaffo {
				hasWaffo = true
				break
			}
		}

		if !hasWaffo {
			waffoMethod := map[string]string{
				"name":      "Waffo (Global Payment)",
				"type":      model.PaymentMethodWaffo,
				"color":     "rgba(var(--semi-blue-5), 1)",
				"min_topup": strconv.Itoa(setting.WaffoMinTopUp),
			}
			payMethods = append(payMethods, waffoMethod)
		}
	}

	data := gin.H{
		"enable_online_topup":              isEpayTopUpEnabled(),
		"enable_stripe_topup":              isStripeTopUpEnabled(),
		"enable_creem_topup":               isCreemTopUpEnabled(),
		"enable_waffo_topup":               enableWaffo,
		"enable_waffo_pancake_topup":       enableWaffoPancake,
		"enable_redemption":                complianceConfirmed,
		"payment_compliance_confirmed":     complianceConfirmed,
		"payment_compliance_terms_version": operation_setting.CurrentComplianceTermsVersion,
		"invite_recharge_rebate_enabled":   complianceConfirmed && rebateRatio > 0,
		"invite_recharge_rebate_ratio":     rebateRatio,
		"waffo_pay_methods": func() any {
			if enableWaffo {
				return setting.GetWaffoPayMethods()
			}
			return nil
		}(),
		"creem_products":          setting.CreemProducts,
		"pay_methods":             payMethods,
		"min_topup":               minimumTopUp(operation_setting.MinTopUp),
		"stripe_min_topup":        stripeMin,
		"waffo_min_topup":         setting.WaffoMinTopUp,
		"waffo_pancake_min_topup": setting.WaffoPancakeMinTopUp,
		"amount_options":          operation_setting.GetPaymentSetting().AmountOptions,
		"discount":                operation_setting.GetPaymentSetting().AmountDiscount,
		"topup_link":              common.TopUpLink,
	}
	common.ApiSuccess(c, data)
}

type EpayRequest struct {
	Amount        int64  `json:"amount"`
	PaymentMethod string `json:"payment_method"`
}

type AmountRequest struct {
	Amount int64 `json:"amount"`
}

func GetEpayClient() *epay.Client {
	if !isEpayWebhookConfigured() {
		return nil
	}
	withUrl, err := epay.NewClient(&epay.Config{
		PartnerID: operation_setting.EpayId,
		Key:       operation_setting.EpayKey,
	}, operation_setting.PayAddress)
	if err != nil {
		return nil
	}
	return withUrl
}

// Keep the original selection for preset discounts, its value in price
// units for the payment gateway, and the exact integer wallet credit.
type topUpQuantity struct {
	requested      int64
	units          decimal.Decimal
	unroundedQuota decimal.Decimal
	quota          int
}

// Stripe applies its group ratio before the final wallet credit can be rounded.
func unroundedTopUpQuantity(amount int64) (topUpQuantity, error) {
	if amount <= 0 || !(common.QuotaPerUnit > 0) || math.IsInf(common.QuotaPerUnit, 0) {
		return topUpQuantity{}, common.NewMessage("Invalid top-up amount")
	}
	rate := decimal.NewFromFloat(common.QuotaPerUnit)
	units := decimal.NewFromInt(amount)
	credit := units.Mul(rate)
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		credit = units
		units = credit.Div(rate)
	}
	return topUpQuantity{requested: amount, units: units, unroundedQuota: credit}, nil
}

func parseTopUpQuantity(amount int64) (topUpQuantity, error) {
	q, err := unroundedTopUpQuantity(amount)
	if err != nil {
		return topUpQuantity{}, err
	}
	quota, err := common.WalletQuotaFromDecimalStrict(q.unroundedQuota)
	if err != nil {
		maximum := decimal.NewFromInt(common.MaxWalletQuota)
		if operation_setting.GetQuotaDisplayType() != operation_setting.QuotaDisplayTypeTokens {
			maximum = maximum.Div(decimal.NewFromFloat(common.QuotaPerUnit)).Floor()
		}
		return topUpQuantity{}, common.NewMessage("Top-up amount cannot exceed {{max}}", map[string]any{"max": maximum.IntPart()})
	}
	if quota <= 0 {
		return topUpQuantity{}, common.NewMessage("Invalid top-up amount")
	}
	q.quota = quota
	return q, nil
}

// A pre-upgrade writer cannot represent fractional units. Leave its amount
// zero so it refuses fulfillment instead of silently crediting a partial order.
func (q topUpQuantity) wholeUnits() int64 {
	if !q.units.IsInteger() || q.units.GreaterThan(decimal.NewFromInt(math.MaxInt64)) {
		return 0
	}
	return q.units.IntPart()
}

// Build the pending order from the same quantity used to quote the payment.
func (q topUpQuantity) pendingOrder(userID int, tradeNo, provider, method string, money float64) *model.TopUp {
	order := &model.TopUp{
		UserId:          userID,
		TradeNo:         tradeNo,
		PaymentProvider: provider,
		PaymentMethod:   method,
		Money:           money,
		Amount:          q.wholeUnits(),
		CreditQuota:     &q.quota,
		CreateTime:      time.Now().Unix(),
		Status:          common.TopUpStatusPending,
	}
	if order.Amount == 0 {
		order.FractionalUnits = new(q.units.InexactFloat64())
	}
	return order
}

// Stripe also applies the group ratio to wallet credit. Read the ratio once
// so a settings change cannot give the two sides of a quote different rates.
func (q topUpQuantity) paymentTerms(unitPrice float64, group string) (groupRatio, total decimal.Decimal) {
	ratio := common.GetTopupGroupRatio(group)
	if ratio == 0 {
		ratio = 1
	}
	discount := operation_setting.GetPaymentSetting().AmountDiscount[int(q.requested)]
	if discount <= 0 {
		discount = 1
	}
	for _, value := range []float64{unitPrice, ratio, discount} {
		if !(value > 0) || math.IsInf(value, 0) {
			return decimal.Zero, decimal.Zero
		}
	}
	groupRatio = decimal.NewFromFloat(ratio)
	total = q.units.Mul(decimal.NewFromFloat(unitPrice)).Mul(groupRatio).Mul(decimal.NewFromFloat(discount))
	return groupRatio, total
}

func (q topUpQuantity) payMoney(unitPrice float64, group string) float64 {
	_, total := q.paymentTerms(unitPrice, group)
	money := total.InexactFloat64()
	if math.IsInf(money, 0) {
		return 0
	}
	return money
}

// Epay and Stripe configure minima in price units. Waffo and Pancake
// already store the minimum in the request unit, including raw tokens.
func minimumTopUp(minTopup int) int64 {
	if !(common.QuotaPerUnit > 0) || math.IsInf(common.QuotaPerUnit, 0) {
		return common.MaxWalletQuota
	}
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		dMinTopup := decimal.NewFromInt(int64(minTopup))
		dQuotaPerUnit := decimal.NewFromFloat(common.QuotaPerUnit)
		quota, err := common.WalletQuotaFromDecimalStrict(dMinTopup.Mul(dQuotaPerUnit).Ceil())
		if err != nil {
			return common.MaxWalletQuota
		}
		minTopup = quota
	}
	return int64(minTopup)
}

func validateCreditedQuota(quota decimal.Decimal) (int, error) {
	value, err := common.WalletQuotaFromDecimalStrict(quota)
	if err != nil {
		return 0, common.NewMessage("Top-up quota exceeds the range the system can represent")
	}
	if value <= 0 {
		return 0, common.NewMessage("Top-up quota must be greater than 0")
	}
	return value, nil
}

// paymentError answers payment endpoints in their {"message": "error",
// "data": text} shape. When err is or wraps a *common.Message, the response
// also carries message_key and message_params for the web console.
func paymentError(c *gin.Context, err error) {
	err = common.PublicError(err)
	body := gin.H{"message": "error", "data": err.Error()}
	var message *common.Message
	if errors.As(err, &message) {
		maps.Copy(body, message.Fields())
	}
	c.JSON(http.StatusOK, body)
}

func rejectInvalidCreditedQuota(c *gin.Context, userId int, quota decimal.Decimal) bool {
	creditedQuota, err := validateCreditedQuota(quota)
	if err == nil {
		err = model.ValidateTopUpQuotaCapacity(userId, creditedQuota)
	}
	if err != nil {
		paymentError(c, err)
		return true
	}
	return false
}

func checkedTopUpQuantity(c *gin.Context, userID int, amount, minimum int64) (topUpQuantity, bool) {
	if amount < minimum {
		paymentError(c, common.NewMessage("Top-up amount cannot be less than {{min}}", map[string]any{"min": minimum}))
		return topUpQuantity{}, false
	}
	q, err := parseTopUpQuantity(amount)
	if err == nil {
		err = model.ValidateTopUpQuotaCapacity(userID, q.quota)
	}
	if err != nil {
		paymentError(c, err)
		return topUpQuantity{}, false
	}
	return q, true
}

func RequestEpay(c *gin.Context) {
	var req EpayRequest
	err := c.ShouldBindJSON(&req)
	if err != nil {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}
	id := c.GetInt("id")
	quantity, ok := checkedTopUpQuantity(c, id, req.Amount, minimumTopUp(operation_setting.MinTopUp))
	if !ok {
		return
	}

	group, err := model.GetUserGroup(id, true)
	if err != nil {
		paymentError(c, common.NewMessage("Failed to get the user group"))
		return
	}
	payMoney := quantity.payMoney(operation_setting.Price, group)
	if payMoney < 0.01 {
		paymentError(c, common.NewMessage("Payment amount is too low"))
		return
	}

	if !operation_setting.ContainsPayMethod(req.PaymentMethod) {
		paymentError(c, common.NewMessage("Payment method does not exist"))
		return
	}

	callBackAddress := service.GetCallbackAddress()
	returnUrl, _ := url.Parse(paymentReturnPath(c, "/console/log"))
	notifyUrl, _ := url.Parse(callBackAddress + "/api/user/epay/notify")
	tradeNo := fmt.Sprintf("%s%d", common.GetRandomString(6), time.Now().Unix())
	tradeNo = fmt.Sprintf("USR%dNO%s", id, tradeNo)
	client := GetEpayClient()
	if client == nil {
		paymentError(c, common.NewMessage("Payment information has not been configured by administrator"))
		return
	}
	uri, params, err := client.Purchase(&epay.PurchaseArgs{
		Type:           req.PaymentMethod,
		ServiceTradeNo: tradeNo,
		Name:           fmt.Sprintf("TUC%d", req.Amount),
		Money:          strconv.FormatFloat(payMoney, 'f', 2, 64),
		Device:         epay.PC,
		NotifyUrl:      notifyUrl,
		ReturnUrl:      returnUrl,
	})
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay failed to start payment user_id=%d trade_no=%s payment_method=%s amount=%d error=%q", id, tradeNo, req.PaymentMethod, req.Amount, err.Error()))
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	topUp := quantity.pendingOrder(id, tradeNo, model.PaymentProviderEpay, req.PaymentMethod, payMoney)
	err = topUp.Insert()
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay failed to create top-up order user_id=%d trade_no=%s payment_method=%s amount=%d error=%q", id, tradeNo, req.PaymentMethod, req.Amount, err.Error()))
		paymentError(c, common.NewMessage("Failed to create order"))
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Epay top-up order created user_id=%d trade_no=%s payment_method=%s amount=%d money=%.2f uri=%q params=%q", id, tradeNo, req.PaymentMethod, req.Amount, payMoney, uri, common.GetJsonString(params)))
	c.JSON(http.StatusOK, gin.H{"message": "success", "data": params, "url": uri})
}

// tradeNo lock
var orderLocks sync.Map
var createLock sync.Mutex

// refCountedMutex 带引用计数的互斥锁，确保最后一个使用者才从 map 中删除
type refCountedMutex struct {
	mu       sync.Mutex
	refCount int
}

// LockOrder 尝试对给定订单号加锁
func LockOrder(tradeNo string) {
	createLock.Lock()
	var rcm *refCountedMutex
	if v, ok := orderLocks.Load(tradeNo); ok {
		rcm = v.(*refCountedMutex)
	} else {
		rcm = &refCountedMutex{}
		orderLocks.Store(tradeNo, rcm)
	}
	rcm.refCount++
	createLock.Unlock()
	rcm.mu.Lock()
}

// UnlockOrder 释放给定订单号的锁
func UnlockOrder(tradeNo string) {
	v, ok := orderLocks.Load(tradeNo)
	if !ok {
		return
	}
	rcm := v.(*refCountedMutex)
	rcm.mu.Unlock()

	createLock.Lock()
	rcm.refCount--
	if rcm.refCount == 0 {
		orderLocks.Delete(tradeNo)
	}
	createLock.Unlock()
}

func EpayNotify(c *gin.Context) {
	if !isEpayWebhookEnabled() {
		logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook rejected reason=webhook_disabled path=%q client_ip=%s", c.Request.RequestURI, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}

	var params map[string]string

	if c.Request.Method == "POST" {
		// POST 请求：从 POST body 解析参数
		if err := c.Request.ParseForm(); err != nil {
			logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to parse POST form path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
			_, _ = c.Writer.Write([]byte("fail"))
			return
		}
		params = lo.Reduce(lo.Keys(c.Request.PostForm), func(r map[string]string, t string, i int) map[string]string {
			r[t] = c.Request.PostForm.Get(t)
			return r
		}, map[string]string{})
	} else {
		// GET 请求：从 URL Query 解析参数
		params = lo.Reduce(lo.Keys(c.Request.URL.Query()), func(r map[string]string, t string, i int) map[string]string {
			r[t] = c.Request.URL.Query().Get(t)
			return r
		}, map[string]string{})
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Epay webhook received request path=%q client_ip=%s method=%s params=%q", c.Request.RequestURI, c.ClientIP(), c.Request.Method, common.GetJsonString(params)))

	if len(params) == 0 {
		logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook params are empty path=%q client_ip=%s", c.Request.RequestURI, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	client := GetEpayClient()
	if client == nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay client is not initialized path=%q client_ip=%s", c.Request.RequestURI, c.ClientIP()))
		_, err := c.Writer.Write([]byte("fail"))
		if err != nil {
			logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
		}
		return
	}
	verifyInfo, err := client.Verify(params)
	if err != nil || !verifyInfo.VerifyStatus {
		if _, writeErr := c.Writer.Write([]byte("fail")); writeErr != nil {
			logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), writeErr.Error()))
		}
		if err != nil {
			logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook signature verification failed path=%q client_ip=%s verify_error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
		} else {
			logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook signature verification failed path=%q client_ip=%s verify_status=false", c.Request.RequestURI, c.ClientIP()))
		}
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Epay webhook signature verified trade_no=%s callback_type=%s trade_status=%s client_ip=%s verify_info=%q", verifyInfo.ServiceTradeNo, verifyInfo.Type, verifyInfo.TradeStatus, c.ClientIP(), common.GetJsonString(verifyInfo)))

	if verifyInfo.TradeStatus == epay.StatusTradeSuccess {
		// 进程内锁只是优化；重复/并发回调的正确性由 RechargeEpay 的
		// 数据库行锁 + 事务内状态校验保证（多实例部署下同样安全）。
		LockOrder(verifyInfo.ServiceTradeNo)
		defer UnlockOrder(verifyInfo.ServiceTradeNo)
		alreadyDone, err := model.RechargeEpay(verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP())
		if err != nil {
			switch {
			case errors.Is(err, model.ErrTopUpNotFound):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay callback order not found trade_no=%s callback_type=%s client_ip=%s verify_info=%q", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP(), common.GetJsonString(verifyInfo)))
			case errors.Is(err, model.ErrPaymentMethodMismatch):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay order payment gateway mismatch trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			case errors.Is(err, model.ErrTopUpStatusInvalid):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay order status invalid trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			default:
				logger.LogError(c.Request.Context(), common.LogText("Epay top-up processing failed trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), err.Error()))
			}
			if _, writeErr := c.Writer.Write([]byte("fail")); writeErr != nil {
				logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), writeErr.Error()))
			}
			return
		}
		if alreadyDone {
			logger.LogInfo(c.Request.Context(), common.LogText("Epay duplicate callback ignored trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
		} else {
			logger.LogInfo(c.Request.Context(), common.LogText("Epay top-up succeeded trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
		}
	} else {
		logger.LogInfo(c.Request.Context(), common.LogText("Epay webhook ignored event trade_no=%s callback_type=%s trade_status=%s client_ip=%s verify_info=%q", verifyInfo.ServiceTradeNo, verifyInfo.Type, verifyInfo.TradeStatus, c.ClientIP(), common.GetJsonString(verifyInfo)))
	}
	if _, writeErr := c.Writer.Write([]byte("success")); writeErr != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), writeErr.Error()))
	}
}

func RequestAmount(c *gin.Context) {
	var req AmountRequest
	err := c.ShouldBindJSON(&req)
	if err != nil {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}

	id := c.GetInt("id")
	quantity, ok := checkedTopUpQuantity(c, id, req.Amount, minimumTopUp(operation_setting.MinTopUp))
	if !ok {
		return
	}
	group, err := model.GetUserGroup(id, true)
	if err != nil {
		paymentError(c, common.NewMessage("Failed to get the user group"))
		return
	}
	payMoney := quantity.payMoney(operation_setting.Price, group)
	if payMoney < 0.01 {
		paymentError(c, common.NewMessage("Payment amount is too low"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "success", "data": strconv.FormatFloat(payMoney, 'f', 2, 64)})
}

// The history API exposes price units, including fractional token purchases.
type topUpHistoryItem struct {
	*model.TopUp
	Amount      float64 `json:"amount"`
	CreditQuota *int    `json:"credit_quota,omitempty"`
	Money       float64 `json:"money"`
}

func topUpHistory(orders []*model.TopUp) []topUpHistoryItem {
	items := make([]topUpHistoryItem, len(orders))
	for i, order := range orders {
		amount := float64(order.Amount)
		if order.PaymentProvider == model.PaymentProviderStripe && order.CheckoutMoney != nil {
			amount = order.Money
		} else if order.FractionalUnits != nil {
			amount = *order.FractionalUnits
		}
		items[i] = topUpHistoryItem{
			TopUp:       order,
			Amount:      amount,
			CreditQuota: order.CreditQuota,
			Money:       order.PaymentAmount(),
		}
	}
	return items
}

func GetUserTopUps(c *gin.Context) {
	userId := c.GetInt("id")
	pageInfo := common.GetPageQuery(c)
	keyword := c.Query("keyword")

	var (
		topups []*model.TopUp
		total  int64
		err    error
	)
	if keyword != "" {
		topups, total, err = model.SearchUserTopUps(userId, keyword, pageInfo)
	} else {
		topups, total, err = model.GetUserTopUps(userId, pageInfo)
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}

	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(topUpHistory(topups))
	common.ApiSuccess(c, pageInfo)
}

// GetAllTopUps 管理员获取全平台充值记录
func GetAllTopUps(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	keyword := c.Query("keyword")

	var (
		topups []*model.TopUp
		total  int64
		err    error
	)
	if keyword != "" {
		topups, total, err = model.SearchAllTopUps(keyword, pageInfo)
	} else {
		topups, total, err = model.GetAllTopUps(pageInfo)
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}

	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(topUpHistory(topups))
	common.ApiSuccess(c, pageInfo)
}

// GetTopUpStats returns paginated order details and quota statistics for administrators.
func GetTopUpStats(c *gin.Context) {
	now := time.Now()
	defaultStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).Unix()
	defaultEnd := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location()).Unix() - 1

	startTime := defaultStart
	endTime := defaultEnd
	var err error
	if raw := c.Query("start_time"); raw != "" {
		startTime, err = strconv.ParseInt(raw, 10, 64)
		if err != nil {
			common.ApiErrorMsg(c, "开始时间无效")
			return
		}
	}
	if raw := c.Query("end_time"); raw != "" {
		endTime, err = strconv.ParseInt(raw, 10, 64)
		if err != nil {
			common.ApiErrorMsg(c, "结束时间无效")
			return
		}
	}
	if startTime < 0 || endTime < startTime {
		common.ApiErrorMsg(c, "时间范围无效")
		return
	}

	pageInfo := common.GetPageQuery(c)
	types := parseBillingHistoryTypes(c.Query("types"))
	reference := strings.TrimSpace(c.Query("keyword"))
	userKeyword := strings.TrimSpace(c.Query("user_keyword"))
	statuses := parseTopUpStatsStringValues(c.Query("status"))
	paymentMethods := parseTopUpStatsStringValues(c.Query("payment_method"))
	invoiceStatuses := parseTopUpStatsIntValues(c.Query("invoice_status"))

	items, total, typeCounts, typeQuotas, err := model.GetBillingHistoryWithTypeStats(model.BillingHistoryFilter{
		UserKeyword:     userKeyword,
		Reference:       reference,
		Types:           types,
		Statuses:        statuses,
		PaymentMethods:  paymentMethods,
		InvoiceStatuses: invoiceStatuses,
		StartTime:       startTime,
		EndTime:         endTime,
		PageInfo:        pageInfo,
	})
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var dailyStats []model.BillingHistoryDailyStat
	if c.Query("include_daily") == "true" {
		dailyStats, err = model.GetBillingHistoryDailyStats(model.BillingHistoryFilter{
			UserKeyword:     userKeyword,
			Reference:       reference,
			Types:           types,
			Statuses:        statuses,
			PaymentMethods:  paymentMethods,
			InvoiceStatuses: invoiceStatuses,
			StartTime:       startTime,
			EndTime:         endTime,
		})
		if err != nil {
			common.ApiError(c, err)
			return
		}
	}

	common.ApiSuccess(c, gin.H{
		"type_counts": typeCounts,
		"type_quotas": typeQuotas,
		"items":       items,
		"total":       total,
		"page":        pageInfo.GetPage(),
		"page_size":   pageInfo.GetPageSize(),
		"daily_stats": dailyStats,
	})
}

func parseTopUpStatsStringValues(raw string) []string {
	values := make([]string, 0)
	for _, value := range strings.Split(raw, ",") {
		if value = strings.TrimSpace(value); value != "" {
			values = append(values, value)
		}
	}
	return values
}

func parseTopUpStatsIntValues(raw string) []int {
	values := make([]int, 0)
	for _, value := range parseTopUpStatsStringValues(raw) {
		parsed, err := strconv.Atoi(value)
		if err == nil && parsed >= model.TopUpInvoiceStatusNone && parsed <= model.TopUpInvoiceStatusReturned {
			values = append(values, parsed)
		}
	}
	return values
}

type AdminTopUpInvoiceRequest struct {
	Action string `json:"action"`
	Type   string `json:"type"`
}

type AdminTopUpInvoiceBatchRequest struct {
	Ids    []int                        `json:"ids"`
	Items  []model.BillingInvoiceTarget `json:"items"`
	Action string                       `json:"action"`
}

func apiTopUpInvoiceError(c *gin.Context, err error, action string) {
	switch {
	case errors.Is(err, model.ErrTopUpNotFound):
		common.ApiErrorMsg(c, "充值订单不存在")
	case errors.Is(err, model.ErrBillingInvoiceNotFound):
		common.ApiErrorMsg(c, "所选入账记录不存在")
	case errors.Is(err, model.ErrBillingInvoiceIneligible):
		common.ApiErrorMsg(c, "只有支付成功的订单和普通兑换码入账可以开票，活动专属兑换不计入统计")
	case errors.Is(err, model.ErrTopUpStatusInvalid):
		common.ApiErrorMsg(c, "只有支付成功的订单可以开票")
	case errors.Is(err, model.ErrTopUpInvoiceStatus):
		if action == model.TopUpInvoiceActionIssue {
			common.ApiErrorMsg(c, "所选订单中存在已开票订单，不能重复开票")
		} else {
			common.ApiErrorMsg(c, "只有已开票订单可以退回")
		}
	case errors.Is(err, model.ErrTopUpInvoiceAction):
		common.ApiErrorMsg(c, "开票操作无效")
	case errors.Is(err, model.ErrTopUpInvoiceBatch):
		common.ApiErrorMsg(c, "批量订单数量或参数无效")
	default:
		common.ApiError(c, err)
	}
}

func recordBillingInvoiceAudit(c *gin.Context, record model.BillingInvoiceRecord, action string) {
	auditAction := "topup.invoice_issue"
	if action == model.TopUpInvoiceActionReturn {
		auditAction = "topup.invoice_return"
	}
	if record.Type == model.BillingTypeRedemption {
		auditAction = "redemption.invoice_issue"
		if action == model.TopUpInvoiceActionReturn {
			auditAction = "redemption.invoice_return"
		}
	}
	recordManageAuditFor(c, record.UserId, auditAction, map[string]interface{}{
		"id":        record.Id,
		"trade_no":  record.Reference,
		"reference": record.Reference,
	})
}

// UpdateTopUpInvoice updates the internal invoice marker for a successful
// top-up. The marker has no effect on payment or balance accounting.
func UpdateTopUpInvoice(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorMsg(c, "订单 ID 无效")
		return
	}

	var req AdminTopUpInvoiceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorMsg(c, "参数错误")
		return
	}
	if req.Action != model.TopUpInvoiceActionIssue && req.Action != model.TopUpInvoiceActionReturn {
		common.ApiErrorMsg(c, "开票操作无效")
		return
	}

	billingType := req.Type
	if billingType == "" {
		billingType = model.BillingTypeOnlineTopup
	}
	if billingType == model.BillingTypeOnlineTopup {
		topUp, err := model.UpdateTopUpInvoiceStatus(id, req.Action, c.GetInt("id"))
		if err != nil {
			apiTopUpInvoiceError(c, err, req.Action)
			return
		}
		recordBillingInvoiceAudit(c, model.BillingInvoiceRecord{
			Id: topUp.Id, Type: model.BillingTypeOnlineTopup,
			UserId: topUp.UserId, Reference: topUp.TradeNo,
		}, req.Action)
		common.ApiSuccess(c, topUp)
		return
	}
	records, err := model.UpdateBillingInvoiceStatuses([]model.BillingInvoiceTarget{{
		Id: id, Type: billingType,
	}}, req.Action, c.GetInt("id"))
	if err != nil {
		apiTopUpInvoiceError(c, err, req.Action)
		return
	}
	recordBillingInvoiceAudit(c, records[0], req.Action)
	common.ApiSuccess(c, records[0])
}

func UpdateTopUpInvoices(c *gin.Context) {
	var req AdminTopUpInvoiceBatchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorMsg(c, "参数错误")
		return
	}
	if req.Action != model.TopUpInvoiceActionIssue && req.Action != model.TopUpInvoiceActionReturn {
		common.ApiErrorMsg(c, "开票操作无效")
		return
	}

	targets := req.Items
	if len(targets) == 0 && len(req.Ids) > 0 {
		topUps, err := model.UpdateTopUpInvoiceStatuses(req.Ids, req.Action, c.GetInt("id"))
		if err != nil {
			apiTopUpInvoiceError(c, err, req.Action)
			return
		}
		for _, topUp := range topUps {
			recordBillingInvoiceAudit(c, model.BillingInvoiceRecord{
				Id: topUp.Id, Type: model.BillingTypeOnlineTopup,
				UserId: topUp.UserId, Reference: topUp.TradeNo,
			}, req.Action)
		}
		common.ApiSuccess(c, gin.H{"count": len(topUps), "items": topUps})
		return
	}
	records, err := model.UpdateBillingInvoiceStatuses(targets, req.Action, c.GetInt("id"))
	if err != nil {
		apiTopUpInvoiceError(c, err, req.Action)
		return
	}
	for _, record := range records {
		recordBillingInvoiceAudit(c, record, req.Action)
	}
	common.ApiSuccess(c, gin.H{"count": len(records), "items": records})
}

type AdminCompleteTopupRequest struct {
	TradeNo string `json:"trade_no"`
}

// AdminCompleteTopUp 管理员补单接口
func AdminCompleteTopUp(c *gin.Context) {
	var req AdminCompleteTopupRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.TradeNo == "" {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	// 订单级互斥，防止并发补单
	LockOrder(req.TradeNo)
	defer UnlockOrder(req.TradeNo)

	if err := model.ManualCompleteTopUp(req.TradeNo, c.ClientIP()); err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, nil)
}
