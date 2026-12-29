package model

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type TopUp struct {
	Id     int   `json:"id"`
	UserId int   `json:"user_id" gorm:"index"`
	Amount int64 `json:"amount"`
	// Exact wallet credit agreed at checkout. NULL keeps pre-upgrade orders
	// on their original provider-specific conversion.
	CreditQuota *int `json:"-" gorm:"type:bigint"`
	// Only needed for purchases that the legacy integer Amount cannot represent.
	// This is for display. Settlement always uses CreditQuota for these rows.
	FractionalUnits *float64 `json:"-"`
	Money           float64  `json:"money"`
	// Stripe's Money holds credited units for older fulfillment nodes. Keep
	// the local-currency checkout price separate so they cannot credit it.
	CheckoutMoney     *float64 `json:"-"`
	TradeNo           string   `json:"trade_no" gorm:"unique;type:varchar(255);index"`
	PaymentMethod     string   `json:"payment_method" gorm:"type:varchar(50)"`
	PaymentProvider   string   `json:"payment_provider" gorm:"type:varchar(50);default:''"`
	CreateTime        int64    `json:"create_time"`
	CompleteTime      int64    `json:"complete_time" gorm:"index:idx_topups_status_complete,priority:2"`
	Status            string   `json:"status" gorm:"index:idx_topups_status_complete,priority:1"`
	InvoiceStatus     int      `json:"invoice_status" gorm:"index"`
	InvoicedAt        int64    `json:"invoiced_at"`
	InvoicedBy        int      `json:"invoiced_by"`
	InvoiceReturnedAt int64    `json:"invoice_returned_at"`
	InvoiceReturnedBy int      `json:"invoice_returned_by"`
}

const (
	TopUpInvoiceStatusNone     = 0
	TopUpInvoiceStatusIssued   = 1
	TopUpInvoiceStatusReturned = 2

	TopUpInvoiceActionIssue    = "issue"
	TopUpInvoiceActionReturn   = "return"
	TopUpStatusRefundPending   = "refund_pending"
	TopUpStatusRefundConfirmed = "refund_confirmed"
	TopUpStatusRefunded        = "refunded"
)

const (
	PaymentMethodStripe       = "stripe"
	PaymentMethodCreem        = "creem"
	PaymentMethodWaffo        = "waffo"
	PaymentMethodWaffoPancake = "waffo_pancake"
	PaymentMethodBalance      = "balance"
)

const (
	PaymentProviderEpay         = "epay"
	PaymentProviderStripe       = "stripe"
	PaymentProviderCreem        = "creem"
	PaymentProviderWaffo        = "waffo"
	PaymentProviderWaffoPancake = "waffo_pancake"
	PaymentProviderBalance      = "balance"
)

// Legacy native orders used ref_ before PaymentProvider was stored. An
// Epay order can have the same method name but uses a different trade prefix.
func (topUp *TopUp) creditProvider() string {
	if topUp.PaymentProvider == "" && strings.HasPrefix(topUp.TradeNo, "ref_") {
		switch topUp.PaymentMethod {
		case PaymentMethodCreem, PaymentMethodStripe:
			return topUp.PaymentMethod
		}
	}
	return topUp.PaymentProvider
}

// Billing history also includes subscription receipts with no wallet credit.
func (topUp *TopUp) billingQuota() int {
	if topUp.CreditQuota != nil {
		return *topUp.CreditQuota
	}
	return calculateTopUpCreditedQuota(topUp.creditProvider(), topUp.Amount, topUp.Money)
}

func calculateTopUpCreditedQuota(paymentProvider string, amount int64, money float64) int {
	var quota decimal.Decimal
	switch paymentProvider {
	case PaymentProviderCreem:
		quota = decimal.NewFromInt(amount)
	case PaymentProviderStripe:
		quota = decimal.NewFromFloat(money).Mul(decimal.NewFromFloat(common.QuotaPerUnit))
	default:
		quota = decimal.NewFromInt(amount).Mul(decimal.NewFromFloat(common.QuotaPerUnit))
	}
	creditedQuota, err := common.WalletQuotaFromDecimalStrict(quota)
	if err != nil {
		return common.MaxWalletQuota
	}
	return creditedQuota
}

func topUpRefundQuota(topUp *TopUp) (int, error) {
	if topUp == nil {
		return 0, ErrInvalidTopUpQuota
	}
	if topUp.PaymentProvider != PaymentProviderStripe && topUp.PaymentProvider != PaymentProviderEpay {
		return 0, ErrTopUpRefundUnsupported
	}
	return topUp.creditedQuota()
}

var (
	ErrPaymentMethodMismatch = errors.New("payment method mismatch")
	ErrTopUpNotFound         = errors.New("topup not found")
	ErrTopUpStatusInvalid    = errors.New("topup status invalid")
	// The quota errors reach the web console, so they carry message keys.
	ErrInvalidTopUpQuota        error = common.NewMessage("Invalid top-up quota")
	ErrTopUpQuotaLimitExceeded  error = common.NewMessage("Top-up quota limit exceeded")
	ErrWalletQuotaLimitExceeded error = common.NewMessage("Wallet quota limit exceeded")
	ErrTopUpInvoiceAction             = errors.New("invalid invoice action")
	ErrTopUpInvoiceStatus             = errors.New("invalid invoice status")
	ErrTopUpInvoiceBatch              = errors.New("invalid invoice batch")
	ErrTopUpRefundUnsupported         = errors.New("top-up refund is not supported for this provider")
	ErrTopUpRefundStatus              = errors.New("top-up order cannot be refunded in its current status")
)

type inviteRechargeRebateResult struct {
	InviterId   int
	InviteeId   int
	RebateQuota int
}

func calculateInviteRechargeRebateQuota(quotaToAdd int) int {
	if quotaToAdd <= 0 || common.InviteRechargeRebateRatio <= 0 {
		return 0
	}
	rebateQuota, err := common.WalletQuotaFromDecimalStrict(
		decimal.NewFromInt(int64(quotaToAdd)).Mul(decimal.NewFromFloat(common.InviteRechargeRebateRatio)),
	)
	if err != nil {
		return 0
	}
	return rebateQuota
}

func isFirstSuccessfulPaidTopUpTx(tx *gorm.DB, userId int) (bool, error) {
	var count int64
	if err := tx.Model(&AffiliateReward{}).
		Where("invitee_id = ? AND type = ?", userId, AffiliateRewardTypeFirstTopUp).
		Count(&count).Error; err != nil || count > 0 {
		return false, err
	}
	if err := tx.Model(&TopUp{}).
		Where("user_id = ? AND status = ? AND (amount > 0 OR credit_quota > 0)", userId, common.TopUpStatusSuccess).
		Count(&count).Error; err != nil || count > 0 {
		return false, err
	}
	if err := tx.Unscoped().Model(&Redemption{}).
		Where("used_user_id = ? AND status = ? AND quota > 0", userId, common.RedemptionCodeStatusUsed).
		Count(&count).Error; err != nil || count > 0 {
		return false, err
	}
	err := tx.Model(&BillingTransaction{}).
		Where("user_id = ? AND type = ? AND status = ? AND detail = ? AND quota > 0",
			userId, BillingTypeAdminAdjustment, "success", "add").Count(&count).Error
	return count == 0, err
}

func completePendingTopUpTx(tx *gorm.DB, topUp *TopUp, quotaToAdd int, userUpdates map[string]any) (*inviteRechargeRebateResult, error) {
	if tx == nil || topUp == nil {
		return nil, errors.New("invalid topup")
	}
	if quotaToAdd <= 0 {
		return nil, ErrInvalidTopUpQuota
	}

	var user User
	if err := lockForUpdate(tx).Select("id", "inviter_id").Where("id = ?", topUp.UserId).First(&user).Error; err != nil {
		return nil, err
	}

	isFirstTopUp, err := isFirstSuccessfulPaidTopUpTx(tx, topUp.UserId)
	if err != nil {
		return nil, err
	}

	topUp.CompleteTime = common.GetTimestamp()
	topUp.Status = common.TopUpStatusSuccess
	if err := tx.Save(topUp).Error; err != nil {
		return nil, err
	}

	if err := creditTopUpQuota(tx, topUp.UserId, quotaToAdd, userUpdates); err != nil {
		return nil, err
	}

	if err := syncSuccessfulLotteryRechargeGrantsTx(tx, topUp); err != nil {
		return nil, err
	}

	return grantInviteRechargeRebateTx(tx, &user, isFirstTopUp, quotaToAdd, int64(topUp.Id))
}

// All recharge paths call this while holding the invitee row lock. Keep the
// upstream reward credit helper so wallet and lifetime limits remain enforced.
func grantInviteRechargeRebateTx(tx *gorm.DB, user *User, isFirstTopUp bool, quotaToAdd int, sourceId int64) (*inviteRechargeRebateResult, error) {
	rebateQuota := calculateInviteRechargeRebateQuota(quotaToAdd)
	if !isFirstTopUp || user.InviterId <= 0 || user.InviterId == user.Id || rebateQuota <= 0 || !operation_setting.IsPaymentComplianceConfirmed() {
		return nil, nil
	}
	// A missing inviter does not prevent crediting the paying user. Lock an
	// existing inviter so deletion cannot race the reward write.
	var inviter User
	if err := lockForUpdate(tx).Select("id").Take(&inviter, user.InviterId).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	created, err := creditAffiliateRewardTx(tx, &AffiliateReward{
		EventKey:  fmt.Sprintf("first-recharge:%d", user.Id),
		InviterId: user.InviterId,
		InviteeId: user.Id,
		Type:      AffiliateRewardTypeFirstTopUp,
		Quota:     rebateQuota,
		SourceId:  sourceId,
	})
	if err != nil {
		return nil, err
	}
	if !created {
		return nil, nil
	}

	return &inviteRechargeRebateResult{
		InviterId:   user.InviterId,
		InviteeId:   user.Id,
		RebateQuota: rebateQuota,
	}, nil
}

func syncSuccessfulLotteryRechargeGrantsTx(tx *gorm.DB, topUp *TopUp) error {
	if tx == nil || topUp == nil || topUp.Status != common.TopUpStatusSuccess {
		return nil
	}
	lotteryConfig := GetLotteryConfig()
	if len(lotteryConfig.GrantRules) == 0 {
		return nil
	}
	createdAt := common.GetTimestamp()
	return syncLotteryRechargeGrants(tx, topUp.UserId, lotteryConfig.GrantRules, createdAt)
}

func recordInviteRechargeRebateLog(result *inviteRechargeRebateResult, quotaToAdd int, payMoney float64) {
	if result == nil || result.RebateQuota <= 0 {
		return
	}
	RecordLog(
		result.InviterId,
		LogTypeSystem,
		common.NewMessage("Invited user's first top-up rebate {{rebate}}, invited user ID: {{id}}, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{
			"rebate": logger.FormatQuota(result.RebateQuota),
			"id":     result.InviteeId,
			"quota":  logger.FormatQuota(quotaToAdd),
			"amount": fmt.Sprintf("%.2f", payMoney),
		}),
	)
}

// creditedQuota returns the wallet quota a completed order adds. Without a snapshot, Creem orders
// store the product quota in Amount, Stripe orders store the charged amount
// after the group ratio in Money, and the other providers store purchased
// units in Amount.
//
// Orders created before PaymentProvider existed need care. Stripe and Creem
// both used "ref_" trade numbers, and early Creem orders left PaymentMethod
// empty, so a "ref_" order without a native PaymentMethod is ambiguous and
// fails closed. Legacy epay orders ("USR" trade numbers) could carry any
// PaymentMethod, including "stripe" or "creem", so PaymentMethod only selects
// a native provider for "ref_" orders.
func (topUp *TopUp) creditedQuota() (int, error) {
	if topUp.CreditQuota != nil {
		if *topUp.CreditQuota <= 0 || *topUp.CreditQuota > common.MaxWalletQuota {
			return 0, ErrInvalidTopUpQuota
		}
		return *topUp.CreditQuota, nil
	}
	provider := topUp.creditProvider()
	if provider == "" && strings.HasPrefix(topUp.TradeNo, "ref_") {
		return 0, ErrInvalidTopUpQuota
	}

	quotaPerUnit := common.QuotaPerUnit
	quotaPerUnitValid := quotaPerUnit > 0 && !math.IsInf(quotaPerUnit, 0)
	var amount decimal.Decimal
	switch provider {
	case PaymentProviderCreem:
		if topUp.Amount <= 0 {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromInt(topUp.Amount)
	case PaymentProviderStripe:
		if !quotaPerUnitValid || !(topUp.Money > 0) || math.IsInf(topUp.Money, 0) {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromFloat(topUp.Money).Mul(decimal.NewFromFloat(quotaPerUnit))
	default:
		if !quotaPerUnitValid || topUp.Amount <= 0 {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromInt(topUp.Amount).Mul(decimal.NewFromFloat(quotaPerUnit))
	}

	quota, err := common.WalletQuotaFromDecimalStrict(amount)
	if err != nil || quota <= 0 {
		return 0, ErrInvalidTopUpQuota
	}
	return quota, nil
}

// PaymentAmount returns the price at checkout, before any Stripe promotion codes.
func (topUp *TopUp) PaymentAmount() float64 {
	if topUp.CheckoutMoney != nil {
		return *topUp.CheckoutMoney
	}
	return topUp.Money
}

func (topUp *TopUp) Insert() error {
	var err error
	err = DB.Create(topUp).Error
	return err
}

func topUpQuotaMaxCurrent(creditedQuota int) (int, error) {
	if creditedQuota <= 0 || creditedQuota > common.MaxWalletQuota {
		return 0, ErrInvalidTopUpQuota
	}
	return common.MaxWalletQuota - creditedQuota, nil
}

// ValidateTopUpQuotaCapacity performs the user-facing pre-payment check. The
// settlement path repeats the same invariant with an atomic conditional
// update, because the wallet balance can change after checkout creation.
func ValidateTopUpQuotaCapacity(userId int, creditedQuota int) error {
	maxCurrentQuota, err := topUpQuotaMaxCurrent(creditedQuota)
	if err != nil {
		return err
	}

	var user User
	if err := DB.Select("quota").Where("id = ?", userId).First(&user).Error; err != nil {
		return err
	}
	if user.Quota > maxCurrentQuota {
		return ErrTopUpQuotaLimitExceeded
	}
	return nil
}

// creditTopUpQuota atomically enforces the wallet ceiling while adding quota.
// Keeping the predicate and increment in one UPDATE prevents two
// concurrent callbacks from both passing a separate read/check.
func creditTopUpQuota(tx *gorm.DB, userId int, creditedQuota int, updates map[string]any) error {
	maxCurrentQuota, err := topUpQuotaMaxCurrent(creditedQuota)
	if err != nil {
		return err
	}

	updateFields := make(map[string]any, len(updates)+1)
	maps.Copy(updateFields, updates)
	updateFields["quota"] = gorm.Expr("quota + ?", creditedQuota)

	result := tx.Model(&User{}).
		Where("id = ? AND quota <= ?", userId, maxCurrentQuota).
		Updates(updateFields)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 1 {
		return nil
	}

	var count int64
	if err := tx.Model(&User{}).Where("id = ?", userId).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return gorm.ErrRecordNotFound
	}
	return ErrTopUpQuotaLimitExceeded
}

func (topUp *TopUp) Update() error {
	var err error
	err = DB.Save(topUp).Error
	return err
}

func GetTopUpByTradeNo(tradeNo string) *TopUp {
	order, _ := FindTopUpByTradeNo(tradeNo)
	return order
}

// FindTopUpByTradeNo returns (nil, nil) for a missing order and
// preserves database errors so webhook callers can request redelivery.
func FindTopUpByTradeNo(tradeNo string) (*TopUp, error) {
	if tradeNo == "" {
		return nil, nil
	}
	var order TopUp
	err := DB.Where("trade_no = ?", tradeNo).First(&order).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &order, nil
}

func UpdatePendingTopUpStatus(tradeNo string, expectedPaymentProvider string, targetStatus string) error {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	return DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return ErrTopUpNotFound
		}
		if expectedPaymentProvider != "" && topUp.PaymentProvider != expectedPaymentProvider {
			return ErrPaymentMethodMismatch
		}
		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}

		topUp.Status = targetStatus
		return tx.Save(topUp).Error
	})
}

func StartTopUpRefund(id int) (*TopUp, error) {
	if id <= 0 {
		return nil, ErrTopUpNotFound
	}
	topUp := &TopUp{}
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).First(topUp, id).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderStripe && topUp.PaymentProvider != PaymentProviderEpay {
			return ErrTopUpRefundUnsupported
		}
		if topUp.Status == TopUpStatusRefunded {
			return nil
		}
		if topUp.Status == TopUpStatusRefundConfirmed {
			return nil
		}
		// Epay's legacy API has no idempotency key. An unresolved request must
		// never be submitted again, including after a timeout or process restart.
		if topUp.PaymentProvider == PaymentProviderEpay && topUp.Status == TopUpStatusRefundPending {
			return common.NewMessage("Epay refund result is unconfirmed; verify it in the payment provider dashboard")
		}
		if topUp.Status != common.TopUpStatusSuccess && topUp.Status != TopUpStatusRefundPending {
			return ErrTopUpRefundStatus
		}
		if paid := topUp.PaymentAmount(); paid <= 0 || math.IsNaN(paid) || math.IsInf(paid, 0) {
			return ErrInvalidTopUpQuota
		}
		quota, err := topUpRefundQuota(topUp)
		if err != nil {
			return err
		}
		var user User
		if err := lockForUpdate(tx).First(&user, topUp.UserId).Error; err != nil {
			return err
		}
		if _, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(int64(user.Quota)).Sub(decimal.NewFromInt(int64(quota)))); err != nil {
			return ErrWalletQuotaLimitExceeded
		}
		if topUp.Status == common.TopUpStatusSuccess {
			result := tx.Model(topUp).Where("status = ?", common.TopUpStatusSuccess).Update("status", TopUpStatusRefundPending)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return ErrTopUpRefundStatus
			}
			topUp.Status = TopUpStatusRefundPending
		}
		return nil
	})
	return topUp, err
}

func GetTopUpRefund(id int) (*TopUp, error) {
	if id <= 0 {
		return nil, ErrTopUpNotFound
	}
	var topUp TopUp
	if err := DB.First(&topUp, id).Error; err != nil {
		return nil, err
	}
	if topUp.PaymentProvider != PaymentProviderEpay && topUp.PaymentProvider != PaymentProviderStripe {
		return nil, ErrTopUpRefundUnsupported
	}
	if topUp.Status != TopUpStatusRefundPending && topUp.Status != TopUpStatusRefundConfirmed && topUp.Status != TopUpStatusRefunded {
		return nil, ErrTopUpRefundStatus
	}
	return &topUp, nil
}

func ConfirmTopUpRefund(id int) error {
	if id <= 0 {
		return ErrTopUpNotFound
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		if err := lockForUpdate(tx).First(topUp, id).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderStripe && topUp.PaymentProvider != PaymentProviderEpay {
			return ErrTopUpRefundUnsupported
		}
		if topUp.Status == TopUpStatusRefundConfirmed || topUp.Status == TopUpStatusRefunded {
			return nil
		}
		if topUp.Status != TopUpStatusRefundPending {
			return ErrTopUpRefundStatus
		}
		return tx.Model(topUp).Update("status", TopUpStatusRefundConfirmed).Error
	})
}

func CancelTopUpRefund(id int) error {
	if id <= 0 {
		return ErrTopUpNotFound
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		if err := lockForUpdate(tx).First(topUp, id).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderEpay || topUp.Status != TopUpStatusRefundPending {
			return ErrTopUpRefundStatus
		}
		return tx.Model(topUp).Update("status", common.TopUpStatusSuccess).Error
	})
}

func CompleteTopUpRefund(id int, operatorId int) error {
	if id <= 0 || operatorId <= 0 {
		return ErrTopUpNotFound
	}
	var quotaDelta int
	var userId int
	err := DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		if err := lockForUpdate(tx).First(topUp, id).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderStripe && topUp.PaymentProvider != PaymentProviderEpay {
			return ErrTopUpRefundUnsupported
		}
		if topUp.Status == TopUpStatusRefunded {
			return nil
		}
		if topUp.Status != TopUpStatusRefundConfirmed {
			return ErrTopUpRefundStatus
		}

		quota, err := topUpRefundQuota(topUp)
		if err != nil {
			return err
		}
		var user User
		if err := lockForUpdate(tx).First(&user, topUp.UserId).Error; err != nil {
			return err
		}
		userId = user.Id
		newQuota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(int64(user.Quota)).Sub(decimal.NewFromInt(int64(quota))))
		if err != nil {
			return err
		}
		quotaDelta = newQuota - user.Quota
		eventKey := fmt.Sprintf("topup-refund:%d", topUp.Id)
		if err := tx.Create(&BillingTransaction{
			EventKey:       eventKey,
			UserId:         topUp.UserId,
			Type:           BillingTypeAdminAdjustment,
			Quota:          quotaDelta,
			Money:          -topUp.PaymentAmount(),
			Reference:      topUp.TradeNo,
			PaymentMethod:  topUp.PaymentProvider,
			Status:         common.TopUpStatusSuccess,
			OperatorUserId: operatorId,
			CreatedAt:      common.GetTimestamp(),
			Detail:         topUp.PaymentProvider + " top-up refund",
		}).Error; err != nil {
			return err
		}
		if err := tx.Model(&User{}).Where("id = ?", user.Id).Update("quota", newQuota).Error; err != nil {
			return err
		}
		return tx.Model(topUp).Update("status", TopUpStatusRefunded).Error
	})
	if err != nil {
		return err
	}
	if quotaDelta != 0 {
		if err := cacheIncrUserQuota(userId, int64(quotaDelta)); err != nil {
			common.SysLog(common.LogText("failed to sync user quota after top-up refund %d: %s", id, err.Error()))
		}
	}
	return nil
}

// RechargeEpay 原子完成易支付订单：订单行锁、状态校验、成功更新与用户额度增加
// 在同一个事务内完成，因此同一订单的并发/重复回调（包括多实例部署下）最多充值一次。
// alreadyDone=true 表示订单此前已完成，本次为幂等重复回调。
// 进程内的 LockOrder 只是优化，正确性由本函数的数据库行锁保证。
func RechargeEpay(tradeNo string, actualPaymentMethod string, callerIp string) (alreadyDone bool, err error) {
	if tradeNo == "" {
		return false, errors.New("payment order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	var quotaToAdd int
	var rebateResult *inviteRechargeRebateResult
	topUp := &TopUp{}
	err = DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderEpay {
			return ErrPaymentMethodMismatch
		}
		if topUp.Status == common.TopUpStatusSuccess {
			alreadyDone = true
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}
		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}
		if actualPaymentMethod != "" && topUp.PaymentMethod != actualPaymentMethod {
			topUp.PaymentMethod = actualPaymentMethod
		}
		var quotaErr error
		quotaToAdd, quotaErr = topUp.creditedQuota()
		if quotaErr != nil {
			return quotaErr
		}
		rebateResult, quotaErr = completePendingTopUpTx(tx, topUp, quotaToAdd, nil)
		return quotaErr
	})
	if err != nil {
		if !errors.Is(err, ErrTopUpNotFound) && !errors.Is(err, ErrPaymentMethodMismatch) && !errors.Is(err, ErrTopUpStatusInvalid) {
			common.SysError(common.LogText("epay topup failed: %s", err.Error()))
		}
		return false, err
	}
	if alreadyDone {
		return true, nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("epay topup"))

	common.SysLog(common.LogText("Epay top-up succeeded trade_no=%s user_id=%d quota_to_add=%d money=%.2f", topUp.TradeNo, topUp.UserId, quotaToAdd, topUp.Money))
	RecordTopupLog(topUp.UserId, common.NewMessage("Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentProviderEpay)
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, topUp.Money)
	return false, nil
}

func Recharge(referenceId string, customerId string, callerIp string) (err error) {
	if referenceId == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	var rebateResult *inviteRechargeRebateResult
	var completed bool
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", referenceId).First(topUp).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrTopUpNotFound
			}
			return err
		}

		if topUp.PaymentProvider != PaymentProviderStripe {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}

		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}

		quotaToAdd, err = topUp.creditedQuota()
		if err != nil {
			return err
		}
		rebateResult, err = completePendingTopUpTx(tx, topUp, quotaToAdd, map[string]any{
			"stripe_customer": customerId,
		})
		if err == nil {
			completed = true
		}
		return err
	})

	if err != nil {
		return err
	}
	if !completed {
		return nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("stripe topup"))

	paid := float64(topUp.Amount)
	if topUp.CheckoutMoney != nil {
		paid = *topUp.CheckoutMoney
	}
	RecordTopupLog(topUp.UserId, common.NewMessage("Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{
		"quota": logger.FormatQuota(quotaToAdd), "amount": paid,
	}), callerIp, topUp.PaymentMethod, PaymentMethodStripe)
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, topUp.PaymentAmount())

	return nil
}

// topUpQueryWindowSeconds 限制充值记录查询的时间窗口（秒）。
const topUpQueryWindowSeconds int64 = 30 * 24 * 60 * 60

// topUpQueryCutoff 返回允许查询的最早 create_time（秒级 Unix 时间戳）。
func topUpQueryCutoff() int64 {
	return common.GetTimestamp() - topUpQueryWindowSeconds
}

func GetUserTopUps(userId int, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	// Start transaction
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	cutoff := topUpQueryCutoff()

	// Get total count within transaction
	err = tx.Model(&TopUp{}).Where("user_id = ? AND create_time >= ?", userId, cutoff).Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Get paginated topups within same transaction
	err = tx.Where("user_id = ? AND create_time >= ?", userId, cutoff).Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Commit transaction
	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return topups, total, nil
}

// GetAllTopUps 获取全平台的充值记录（管理员使用，不限制时间窗口）
func GetAllTopUps(pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	if err = tx.Model(&TopUp{}).Count(&total).Error; err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return topups, total, nil
}

// UpdateTopUpInvoiceStatus changes only the internal invoice marker. It never
// modifies payment state, user quota, or billing transactions.
func UpdateTopUpInvoiceStatus(id int, action string, operatorId int) (*TopUp, error) {
	topUps, err := UpdateTopUpInvoiceStatuses([]int{id}, action, operatorId)
	if err != nil {
		return nil, err
	}
	return topUps[0], nil
}

func UpdateTopUpInvoiceStatuses(ids []int, action string, operatorId int) ([]*TopUp, error) {
	if len(ids) == 0 || len(ids) > 100 || operatorId <= 0 {
		return nil, ErrTopUpInvoiceBatch
	}
	seen := make(map[int]struct{}, len(ids))
	uniqueIds := make([]int, 0, len(ids))
	for _, id := range ids {
		if id <= 0 {
			return nil, ErrTopUpInvoiceBatch
		}
		if _, exists := seen[id]; !exists {
			seen[id] = struct{}{}
			uniqueIds = append(uniqueIds, id)
		}
	}
	if action != TopUpInvoiceActionIssue && action != TopUpInvoiceActionReturn {
		return nil, ErrTopUpInvoiceAction
	}

	topUps := make([]*TopUp, 0, len(uniqueIds))
	now := common.GetTimestamp()
	err := DB.Transaction(func(tx *gorm.DB) error {
		locked := make([]TopUp, 0, len(uniqueIds))
		if err := lockForUpdate(tx).Where("id IN ?", uniqueIds).Order("id ASC").Find(&locked).Error; err != nil {
			return err
		}
		if len(locked) != len(uniqueIds) {
			return ErrTopUpNotFound
		}
		for index := range locked {
			if locked[index].Status != common.TopUpStatusSuccess {
				return ErrTopUpStatusInvalid
			}
			if action == TopUpInvoiceActionIssue && locked[index].InvoiceStatus == TopUpInvoiceStatusIssued {
				return ErrTopUpInvoiceStatus
			}
			if action == TopUpInvoiceActionReturn && locked[index].InvoiceStatus != TopUpInvoiceStatusIssued {
				return ErrTopUpInvoiceStatus
			}
		}

		var updates map[string]interface{}
		if action == TopUpInvoiceActionIssue {
			updates = map[string]interface{}{
				"invoice_status":      TopUpInvoiceStatusIssued,
				"invoiced_at":         now,
				"invoiced_by":         operatorId,
				"invoice_returned_at": 0,
				"invoice_returned_by": 0,
			}
		} else {
			updates = map[string]interface{}{
				"invoice_status":      TopUpInvoiceStatusReturned,
				"invoice_returned_at": now,
				"invoice_returned_by": operatorId,
			}
		}
		if err := tx.Model(&TopUp{}).Where("id IN ?", uniqueIds).Updates(updates).Error; err != nil {
			return err
		}
		for _, topUp := range locked {
			copy := topUp
			topUps = append(topUps, &copy)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, topUp := range topUps {
		if action == TopUpInvoiceActionIssue {
			topUp.InvoiceStatus = TopUpInvoiceStatusIssued
			topUp.InvoicedAt = now
			topUp.InvoicedBy = operatorId
			topUp.InvoiceReturnedAt = 0
			topUp.InvoiceReturnedBy = 0
		} else {
			topUp.InvoiceStatus = TopUpInvoiceStatusReturned
			topUp.InvoiceReturnedAt = now
			topUp.InvoiceReturnedBy = operatorId
		}
	}
	return topUps, nil
}

func initializeTopUpInvoiceFields() error {
	columns := []string{
		"invoice_status",
		"invoiced_at",
		"invoiced_by",
		"invoice_returned_at",
		"invoice_returned_by",
	}
	for _, column := range columns {
		if err := DB.Model(&TopUp{}).Where(column+" IS NULL").Update(column, 0).Error; err != nil {
			return err
		}
	}
	return nil
}

// searchTopUpCountHardLimit 搜索充值记录时 COUNT 的安全上限，
// 防止对超大表执行无界 COUNT 触发 DoS。
const searchTopUpCountHardLimit = 10000

// SearchUserTopUps 按订单号搜索某用户的充值记录
func SearchUserTopUps(userId int, keyword string, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := tx.Model(&TopUp{}).Where("user_id = ? AND create_time >= ?", userId, topUpQueryCutoff())
	if keyword != "" {
		pattern, perr := sanitizeLikePattern(keyword)
		if perr != nil {
			tx.Rollback()
			return nil, 0, perr
		}
		query = query.Where("trade_no LIKE ? ESCAPE '!'", pattern)
	}

	if err = query.Limit(searchTopUpCountHardLimit).Count(&total).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to count search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = query.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}
	return topups, total, nil
}

// SearchAllTopUps 按订单号搜索全平台充值记录（管理员使用，不限制时间窗口）
func SearchAllTopUps(keyword string, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := tx.Model(&TopUp{})
	if keyword != "" {
		pattern, perr := sanitizeLikePattern(keyword)
		if perr != nil {
			tx.Rollback()
			return nil, 0, perr
		}
		query = query.Where("trade_no LIKE ? ESCAPE '!'", pattern)
	}

	if err = query.Limit(searchTopUpCountHardLimit).Count(&total).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to count search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = query.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}
	return topups, total, nil
}

// ManualCompleteTopUp 管理员手动完成订单并给用户充值
func ManualCompleteTopUp(tradeNo string, callerIp string) error {
	if tradeNo == "" {
		return common.NewMessage("Order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	var userId int
	var quotaToAdd int
	var payMoney float64
	var paymentMethod string
	var completed bool
	var rebateResult *inviteRechargeRebateResult

	err := DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		// 行级锁，避免并发补单
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return common.NewMessage("Top-up order does not exist")
		}

		// 幂等处理：已成功直接返回
		if topUp.Status == common.TopUpStatusSuccess {
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}

		if topUp.Status != common.TopUpStatusPending {
			return common.NewMessage("Order is not pending payment and cannot be completed")
		}

		// 与各支付渠道回调共用同一额度换算，避免补单与回调入账不一致
		var quotaErr error
		quotaToAdd, quotaErr = topUp.creditedQuota()
		if quotaErr != nil {
			return quotaErr
		}

		var err error
		rebateResult, err = completePendingTopUpTx(tx, topUp, quotaToAdd, nil)
		if err != nil {
			return err
		}

		userId = topUp.UserId
		payMoney = topUp.PaymentAmount()
		paymentMethod = topUp.PaymentMethod
		completed = true
		return nil
	})

	if err != nil {
		return err
	}

	if !completed {
		return nil
	}

	// 事务外记录日志，避免阻塞
	syncCreditUserQuotaCache(userId, quotaToAdd, common.LogText("manual topup"))
	RecordTopupLog(userId, common.NewMessage("Administrator completed the order, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%f", payMoney)}), callerIp, paymentMethod, "admin")
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, payMoney)
	return nil
}

func RechargeCreem(referenceId string, customerEmail string, customerName string, callerIp string) (err error) {
	if referenceId == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	var rebateResult *inviteRechargeRebateResult
	var completed bool
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", referenceId).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderCreem {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		quotaToAdd, err = topUp.creditedQuota()
		if err != nil {
			return err
		}

		// 构建更新字段，优先使用邮箱，如果邮箱为空则使用用户名
		updateFields := map[string]any{}

		// 如果有客户邮箱，尝试更新用户邮箱（仅当用户邮箱为空时）
		if customerEmail != "" {
			// 先检查用户当前邮箱是否为空
			var user User
			err = tx.Where("id = ?", topUp.UserId).First(&user).Error
			if err != nil {
				return err
			}

			// 如果用户邮箱为空，则更新为支付时使用的邮箱
			if user.Email == "" {
				updateFields["email"] = customerEmail
			}
		}

		rebateResult, err = completePendingTopUpTx(tx, topUp, quotaToAdd, updateFields)
		if err == nil {
			completed = true
		}
		return err
	})

	if err != nil {
		common.SysError(common.LogText("creem topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	if !completed {
		return nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("creem topup"))

	RecordTopupLog(topUp.UserId, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Creem", "quota": quotaToAdd, "amount": fmt.Sprintf("%.2f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentMethodCreem)
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, topUp.Money)

	return nil
}

func RechargeWaffo(tradeNo string, callerIp string) (err error) {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	var rebateResult *inviteRechargeRebateResult
	var completed bool
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderWaffo {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		quotaToAdd, err = topUp.creditedQuota()
		if err != nil {
			return err
		}

		rebateResult, err = completePendingTopUpTx(tx, topUp, quotaToAdd, nil)
		if err == nil {
			completed = true
		}
		return err
	})

	if err != nil {
		common.SysError(common.LogText("waffo topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	if !completed {
		return nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, "waffo topup")
	RecordTopupLog(topUp.UserId, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Waffo", "quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%.2f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentMethodWaffo)
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, topUp.Money)

	return nil
}

func RechargeWaffoPancake(tradeNo string) (err error) {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	var rebateResult *inviteRechargeRebateResult
	var completed bool
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderWaffoPancake {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return syncSuccessfulLotteryRechargeGrantsTx(tx, topUp)
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		quotaToAdd, err = topUp.creditedQuota()
		if err != nil {
			return err
		}

		rebateResult, err = completePendingTopUpTx(tx, topUp, quotaToAdd, nil)
		if err == nil {
			completed = true
		}
		return err
	})

	if err != nil {
		common.SysError(common.LogText("waffo pancake topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	if !completed {
		return nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, "waffo pancake topup")
	RecordLog(topUp.UserId, LogTypeTopup, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Waffo Pancake", "quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%.2f", topUp.Money)}))
	recordInviteRechargeRebateLog(rebateResult, quotaToAdd, topUp.Money)

	return nil
}
