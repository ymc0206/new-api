package model

import (
	"crypto/rand"
	"errors"
	"io"
	"math"
	"math/big"
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type Redemption struct {
	RandomAmount      bool           `json:"random_amount"`
	TotalAmount       int            `json:"total_amount"`
	TotalCount        int            `json:"total_count"`
	MaxAmount         int            `json:"max_amount"`
	ClaimedAmount     int            `json:"claimed_amount"`
	ClaimedCount      int            `json:"claimed_count"`
	AmountUnit        string         `json:"amount_unit" gorm:"type:varchar(32)"`
	QuotaPerAmount    string         `json:"quota_per_amount" gorm:"type:varchar(64)"`
	Id                int            `json:"id"`
	UserId            int            `json:"user_id"`
	Key               string         `json:"key" gorm:"type:char(32);uniqueIndex"`
	Status            int            `json:"status" gorm:"default:1"`
	Name              string         `json:"name" gorm:"index"`
	Quota             int            `json:"quota" gorm:"default:100"`
	CreatedTime       int64          `json:"created_time" gorm:"bigint"`
	RedeemedTime      int64          `json:"redeemed_time" gorm:"bigint"`
	Count             int            `json:"count" gorm:"-:all"` // only for api request
	UsedUserId        int            `json:"used_user_id"`
	DeletedAt         gorm.DeletedAt `gorm:"index"`
	ExpiredTime       int64          `json:"expired_time" gorm:"bigint"` // 过期时间，0 表示不过期
	BatchId           string         `json:"batch_id" gorm:"type:varchar(32);index"`
	LimitOnePerUser   bool           `json:"limit_one_per_user" gorm:"default:false"`
	InvoiceStatus     int            `json:"invoice_status" gorm:"default:0;index"`
	InvoicedAt        int64          `json:"invoiced_at" gorm:"bigint;default:0"`
	InvoicedBy        int            `json:"invoiced_by" gorm:"default:0"`
	InvoiceReturnedAt int64          `json:"invoice_returned_at" gorm:"bigint;default:0"`
	InvoiceReturnedBy int            `json:"invoice_returned_by" gorm:"default:0"`
}

type RedemptionBatchClaim struct {
	Quota        int    `json:"quota"`
	Amount       int    `json:"amount"`
	Id           int    `json:"id"`
	BatchId      string `json:"batch_id" gorm:"type:varchar(32);uniqueIndex:idx_redemption_batch_user,priority:1"`
	UserId       int    `json:"user_id" gorm:"uniqueIndex:idx_redemption_batch_user,priority:2"`
	RedemptionId int    `json:"redemption_id" gorm:"index"`
	CreatedTime  int64  `json:"created_time" gorm:"bigint"`
}

func GetAllRedemptions(startIdx int, num int) (redemptions []*Redemption, total int64, err error) {
	// 开始事务
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	// 获取总数
	err = tx.Model(&Redemption{}).Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// 获取分页数据
	err = tx.Order("id desc").Limit(num).Offset(startIdx).Find(&redemptions).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// 提交事务
	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return redemptions, total, nil
}

func SearchRedemptions(keyword string, status string, startIdx int, num int) (redemptions []*Redemption, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := tx.Model(&Redemption{})

	if keyword != "" {
		if id, err := strconv.Atoi(keyword); err == nil {
			query = query.Where("id = ? OR name LIKE ?", id, keyword+"%")
		} else {
			query = query.Where("name LIKE ?", keyword+"%")
		}
	}

	if status != "" {
		now := common.GetTimestamp()
		switch status {
		case "expired":
			query = query.Where(
				"status = ? AND expired_time != 0 AND expired_time < ?",
				common.RedemptionCodeStatusEnabled,
				now,
			)
		case strconv.Itoa(common.RedemptionCodeStatusEnabled):
			query = query.Where(
				"status = ? AND (expired_time = 0 OR expired_time >= ?)",
				common.RedemptionCodeStatusEnabled,
				now,
			)
		case strconv.Itoa(common.RedemptionCodeStatusDisabled):
			query = query.Where("status = ?", common.RedemptionCodeStatusDisabled)
		case strconv.Itoa(common.RedemptionCodeStatusUsed):
			query = query.Where("status = ?", common.RedemptionCodeStatusUsed)
		}
	}

	// Get total count
	err = query.Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Get paginated data
	err = query.Order("id desc").Limit(num).Offset(startIdx).Find(&redemptions).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return redemptions, total, nil
}

func GetRedemptionById(id int) (*Redemption, error) {
	if id == 0 {
		return nil, common.NewMessage("ID is empty")
	}
	redemption := Redemption{Id: id}
	var err error = nil
	err = DB.First(&redemption, "id = ?", id).Error
	return &redemption, err
}

func Redeem(key string, userId int) (quota int, err error) {
	if key == "" {
		return 0, ErrRedemptionNotProvided
	}
	if userId == 0 {
		return 0, errors.New("invalid user id")
	}
	redemption := &Redemption{}
	var rebateResult *inviteRechargeRebateResult

	keyCol := "`key`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		keyCol = `"key"`
	}
	common.RandomSleep()
	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(keyCol+" = ?", key).First(redemption).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrRedemptionInvalid
			}
			return err
		}
		if redemption.Status != common.RedemptionCodeStatusEnabled {
			return ErrRedemptionUsed
		}
		if redemption.ExpiredTime != 0 && redemption.ExpiredTime < common.GetTimestamp() {
			return ErrRedemptionExpired
		}
		var user User
		if err := lockForUpdate(tx).Select("id", "inviter_id").Where("id = ?", userId).First(&user).Error; err != nil {
			return err
		}
		isFirstRecharge, err := isFirstSuccessfulPaidTopUpTx(tx, userId)
		if err != nil {
			return err
		}
		if redemption.LimitOnePerUser || redemption.RandomAmount {
			if redemption.BatchId == "" {
				return errors.New("兑换码批次编号为空")
			}
			claim := &RedemptionBatchClaim{
				BatchId:      redemption.BatchId,
				UserId:       userId,
				RedemptionId: redemption.Id,
				CreatedTime:  common.GetTimestamp(),
			}
			result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(claim)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return ErrRedemptionBatchLimit
			}
		}
		quota = redemption.Quota
		amount := 0
		updates := map[string]any{
			"redeemed_time": common.GetTimestamp(),
			"status":        common.RedemptionCodeStatusUsed,
			"used_user_id":  userId,
		}
		query := tx.Model(&Redemption{}).Where("id = ? AND status = ?", redemption.Id, common.RedemptionCodeStatusEnabled)
		if redemption.RandomAmount {
			remaining := redemption.TotalAmount - redemption.ClaimedAmount
			count := redemption.TotalCount - redemption.ClaimedCount
			if remaining <= 0 || count <= 0 {
				return ErrRedemptionUsed
			}
			amount, err = randomRedemptionAmount(rand.Reader, remaining, count, redemption.MaxAmount)
			if err != nil {
				return err
			}
			rate, err := decimal.NewFromString(redemption.QuotaPerAmount)
			if err != nil || !rate.IsPositive() {
				return errors.New("invalid random redemption rate")
			}
			before, err := common.WalletQuotaFromDecimalStrict(rate.Mul(decimal.NewFromInt(int64(redemption.ClaimedAmount))))
			if err != nil {
				return err
			}
			after, err := common.WalletQuotaFromDecimalStrict(rate.Mul(decimal.NewFromInt(int64(redemption.ClaimedAmount + amount))))
			if err != nil {
				return err
			}
			quota = after - before
			if quota <= 0 {
				return errors.New("invalid random redemption quota")
			}
			updates["claimed_amount"] = redemption.ClaimedAmount + amount
			updates["claimed_count"] = redemption.ClaimedCount + 1
			if count > 1 {
				updates["status"] = common.RedemptionCodeStatusEnabled
			}
			// SQLite has no FOR UPDATE; this predicate also prevents stale draws.
			query = query.Where("claimed_count = ? AND claimed_amount = ?", redemption.ClaimedCount, redemption.ClaimedAmount)
		}
		result := query.Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return ErrRedemptionUsed
		}
		if redemption.RandomAmount {
			if err := tx.Model(&RedemptionBatchClaim{}).Where("batch_id = ? AND user_id = ?", redemption.BatchId, userId).
				Updates(map[string]any{"quota": quota, "amount": amount}).Error; err != nil {
				return err
			}
		}
		if err := creditTopUpQuota(tx, userId, quota, nil); err != nil {
			return err
		}
		rebateResult, err = grantInviteRechargeRebateTx(tx, &user, isFirstRecharge, quota, int64(redemption.Id))
		return err
	})
	if err != nil {
		common.SysError(common.LogText("redemption failed: %s", err.Error()))
		if errors.Is(err, ErrRedemptionInvalid) ||
			errors.Is(err, ErrRedemptionUsed) ||
			errors.Is(err, ErrRedemptionExpired) ||
			errors.Is(err, ErrRedemptionBatchLimit) {
			return 0, err
		}
		return 0, ErrRedeemFailed
	}
	syncCreditUserQuotaCache(userId, quota, common.LogText("redemption"))
	RecordLog(userId, LogTypeTopup, common.NewMessage("Topped up {{quota}} with a redemption code, code ID {{id}}", map[string]any{"quota": logger.FormatQuota(quota), "id": redemption.Id}))
	recordInviteRechargeRebateLog(rebateResult, quota, 0)
	return quota, nil
}

// randomRedemptionAmount implements the integer double-mean method:
// draw uniformly up to twice the remaining average, subject to the claim cap
// and leaving a feasible positive amount for every remaining claimant.
func randomRedemptionAmount(entropy io.Reader, remaining, count, maxAmount int) (int, error) {
	if count < 1 || count > 1000000 || remaining < count || remaining > 1000000000 ||
		maxAmount < 1 || maxAmount > 1000000000 || int64(remaining) > int64(count)*int64(maxAmount) {
		return 0, errors.New("invalid random redemption balance")
	}
	budget, shares, cap := int64(remaining), int64(count), int64(maxAmount)
	lower := max(int64(1), budget-(shares-1)*cap)
	upper := min(cap, budget-shares+1, 2*budget/shares)
	// With one share left, both bounds equal the entire remaining budget.
	draw, err := rand.Int(entropy, big.NewInt(upper-lower+1))
	if err != nil {
		return 0, err
	}
	return int(lower + draw.Int64()), nil
}

// PrepareRandomRedemption freezes the denomination and conversion at creation.
// Later currency-setting changes must not change the value of an issued packet.
func (redemption *Redemption) PrepareRandomRedemption() error {
	if !redemption.RandomAmount {
		return nil
	}
	if redemption.Count != 1 || redemption.TotalCount < 1 || redemption.TotalCount > 1000000 ||
		redemption.TotalAmount < redemption.TotalCount || redemption.TotalAmount > 1000000000 ||
		redemption.MaxAmount < 1 || redemption.MaxAmount > 1000000000 ||
		int64(redemption.MaxAmount)*int64(redemption.TotalCount) < int64(redemption.TotalAmount) {
		return common.NewMessage("Invalid random packet: use whole amounts, 1-1000000 claims, and a total between the claim count and claim count times the maximum")
	}
	unit := operation_setting.GetQuotaDisplayType()
	rate := common.QuotaPerUnit
	exchange := 1.0
	switch unit {
	case operation_setting.QuotaDisplayTypeCNY:
		exchange = operation_setting.USDExchangeRate
	case operation_setting.QuotaDisplayTypeCustom:
		exchange = operation_setting.GetGeneralSetting().CustomCurrencyExchangeRate
		unit = operation_setting.GetGeneralSetting().CustomCurrencySymbol
	case operation_setting.QuotaDisplayTypeTokens:
		rate = 1
	}
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 || math.IsNaN(exchange) || math.IsInf(exchange, 0) || exchange <= 0 {
		return common.NewMessage("Invalid random packet currency settings")
	}
	quotaRate := decimal.NewFromFloat(rate).Div(decimal.NewFromFloat(exchange))
	if quotaRate.LessThan(decimal.NewFromInt(1)) {
		return common.NewMessage("Invalid random packet currency settings")
	}
	quota, err := common.WalletQuotaFromDecimalStrict(quotaRate.Mul(decimal.NewFromInt(int64(redemption.TotalAmount))))
	if err != nil {
		return err
	}
	redemption.Quota = quota
	redemption.QuotaPerAmount = quotaRate.String()
	redemption.AmountUnit = unit
	redemption.LimitOnePerUser = true
	redemption.ClaimedAmount, redemption.ClaimedCount = 0, 0
	return nil
}

func CreateRedemptions(redemption *Redemption) ([]string, error) {
	if err := redemption.PrepareRandomRedemption(); err != nil {
		return nil, err
	}
	if redemption.Count <= 0 {
		return nil, errors.New("兑换码数量必须大于 0")
	}
	if redemption.Quota <= 0 {
		return nil, errors.New("redemption quota must be positive")
	}
	if err := common.ValidateWalletQuota(redemption.Quota); err != nil {
		return nil, err
	}

	batchId := common.GetUUID()
	createdTime := common.GetTimestamp()
	keys := make([]string, redemption.Count)
	redemptions := make([]Redemption, redemption.Count)
	for i := range redemptions {
		keys[i] = common.GetUUID()
		redemptions[i] = Redemption{
			RandomAmount:    redemption.RandomAmount,
			TotalAmount:     redemption.TotalAmount,
			TotalCount:      redemption.TotalCount,
			MaxAmount:       redemption.MaxAmount,
			AmountUnit:      redemption.AmountUnit,
			QuotaPerAmount:  redemption.QuotaPerAmount,
			UserId:          redemption.UserId,
			Name:            redemption.Name,
			Key:             keys[i],
			CreatedTime:     createdTime,
			Quota:           redemption.Quota,
			ExpiredTime:     redemption.ExpiredTime,
			BatchId:         batchId,
			LimitOnePerUser: redemption.LimitOnePerUser,
		}
	}

	err := DB.Transaction(func(tx *gorm.DB) error {
		return tx.Create(&redemptions).Error
	})
	if err != nil {
		return nil, err
	}
	return keys, nil
}

func (redemption *Redemption) Insert() error {
	if redemption.Quota <= 0 {
		return errors.New("redemption quota must be positive")
	}
	if err := common.ValidateWalletQuota(redemption.Quota); err != nil {
		return err
	}
	var err error
	err = DB.Create(redemption).Error
	return err
}

func (redemption *Redemption) SelectUpdate() error {
	// An exhausted random packet must not be reopened by a stale admin edit.
	query := DB.Model(redemption)
	if redemption.RandomAmount {
		query = query.Where("claimed_count < total_count")
	}
	return query.Select("status").Updates(redemption).Error
}

// Update edits redemption metadata without resetting concurrent claim progress.
func (redemption *Redemption) Update() error {
	if redemption.Quota <= 0 {
		return errors.New("redemption quota must be positive")
	}
	if err := common.ValidateWalletQuota(redemption.Quota); err != nil {
		return err
	}
	return DB.Model(redemption).Select("name", "quota", "expired_time").Updates(redemption).Error
}

func (redemption *Redemption) Delete() error {
	var err error
	err = DB.Delete(redemption).Error
	return err
}

func DeleteRedemptionById(id int) (err error) {
	if id == 0 {
		return common.NewMessage("ID is empty")
	}
	redemption := Redemption{Id: id}
	err = DB.Where(redemption).First(&redemption).Error
	if err != nil {
		return err
	}
	return redemption.Delete()
}

func BatchDeleteRedemptions(ids []int) (int64, error) {
	if len(ids) == 0 {
		return 0, errors.New("兑换码 ID 不能为空")
	}
	if len(ids) > 1000 {
		return 0, errors.New("单次最多删除 1000 个兑换码")
	}

	uniqueIds := make([]int, 0, len(ids))
	seen := make(map[int]struct{}, len(ids))
	for _, id := range ids {
		if id <= 0 {
			return 0, errors.New("兑换码 ID 无效")
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		uniqueIds = append(uniqueIds, id)
	}

	result := DB.Where("id IN ?", uniqueIds).Delete(&Redemption{})
	return result.RowsAffected, result.Error
}

func DeleteInvalidRedemptions() (int64, error) {
	now := common.GetTimestamp()
	result := DB.Where("status IN ? OR (status = ? AND expired_time != 0 AND expired_time < ?)", []int{common.RedemptionCodeStatusUsed, common.RedemptionCodeStatusDisabled}, common.RedemptionCodeStatusEnabled, now).Delete(&Redemption{})
	return result.RowsAffected, result.Error
}
