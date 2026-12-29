package model

import (
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

// API keys share the subscription calendar, but never grant wallet funds.
func NextTokenQuotaReset(period string, limit int, now time.Time) (int64, error) {
	switch period {
	case "", SubscriptionResetNever:
		return 0, nil
	case SubscriptionResetDaily, SubscriptionResetWeekly, SubscriptionResetMonthly:
		if limit <= 0 {
			return 0, common.NewMessage("Quota must be a positive number")
		}
		return calcNextResetTime(now, &SubscriptionPlan{QuotaResetPeriod: period}, 0), nil
	default:
		return 0, common.NewMessage("Invalid parameters")
	}
}

// Only the first reader after a boundary may refill the key. Reload even when
// the conditional update loses, since another request may already have spent
// part of the new allowance or the owner may have disabled the key.
func (token *Token) refreshQuotaIfDue() error {
	if token.QuotaNextResetAt <= 0 || token.UnlimitedQuota || token.QuotaNextResetAt > common.GetTimestamp() {
		return nil
	}
	now := time.Now()
	next, err := NextTokenQuotaReset(token.QuotaResetPeriod, token.QuotaLimit, now)
	if err != nil || next == 0 {
		return common.NewMessage("Invalid parameters")
	}
	// Skip missed periods without accumulating allowances. Use the start of
	// this period as the cutoff for delayed quota writes.
	start := time.Unix(next, 0)
	switch token.QuotaResetPeriod {
	case SubscriptionResetDaily:
		start = start.AddDate(0, 0, -1)
	case SubscriptionResetWeekly:
		start = start.AddDate(0, 0, -7)
	case SubscriptionResetMonthly:
		start = start.AddDate(0, -1, 0)
	}
	if err := invalidateTokenCacheForMutation(token.Key); err != nil {
		return err
	}
	err = DB.Model(&Token{}).
		Where("id = ? AND user_id = ? AND unlimited_quota = ?", token.Id, token.UserId, false).
		Where("quota_next_reset_at = ? AND quota_reset_period = ? AND quota_limit = ?", token.QuotaNextResetAt, token.QuotaResetPeriod, token.QuotaLimit).
		Updates(map[string]any{
			"remain_quota":        token.QuotaLimit,
			"quota_next_reset_at": next,
			"quota_reset_at":      start.UnixMicro(),
			"status":              restoredTokenStatus(now.Unix()),
		}).Error
	if err != nil {
		return err
	}
	var current Token
	if err := DB.Where("id = ? AND user_id = ?", token.Id, token.UserId).First(&current).Error; err != nil {
		return err
	}
	if current.Key != token.Key {
		return gorm.ErrRecordNotFound
	}
	*token = current
	return invalidateTokenCacheForMutation(token.Key)
}

func restoredTokenStatus(now int64) any {
	return gorm.Expr("CASE WHEN status = ? AND (expired_time = -1 OR expired_time > ?) THEN ? ELSE status END",
		common.TokenStatusExhausted, now, common.TokenStatusEnabled)
}

// Lifetime usage includes the full batch. Only changes since the last reset
// affect the remaining allowance. The normal path still uses one SQL update.
func applyBatchedTokenQuota(tx *gorm.DB, id int, delta batchDelta) error {
	first := delta.tokenChanges[0].at
	for _, change := range delta.tokenChanges {
		first = min(first, change.at)
	}
	result := tx.Unscoped().Model(&Token{}).Where("id = ? AND quota_reset_at <= ?", id, first).Updates(map[string]any{
		"remain_quota":  gorm.Expr("remain_quota + ?", delta.quota),
		"used_quota":    gorm.Expr("used_quota - ?", delta.quota),
		"accessed_time": common.GetTimestamp(),
	})
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var token Token
	result = lockForUpdate(tx).Unscoped().Select("quota_reset_at").Where("id = ?", id).Find(&token)
	if result.Error != nil || result.RowsAffected == 0 {
		return result.Error // A hard-deleted key has no counters left to update.
	}
	var current int
	for _, change := range delta.tokenChanges {
		if change.at >= token.QuotaResetAt {
			current = sumBatchDelta(BatchUpdateTypeTokenQuota, id, current, change.amount)
		}
	}
	return tx.Unscoped().Model(&Token{}).Where("id = ?", id).Updates(map[string]any{
		"remain_quota":  gorm.Expr("remain_quota + ?", current),
		"used_quota":    gorm.Expr("used_quota - ?", delta.quota),
		"accessed_time": common.GetTimestamp(),
	}).Error
}
