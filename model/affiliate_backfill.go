package model

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type AffiliateBackfillRequest struct {
	InviterId int    `json:"inviter_id"`
	InviteeId int    `json:"invitee_id"`
	Reason    string `json:"reason"`
}

type AffiliateBackfillResult struct {
	InviterId         int    `json:"inviter_id"`
	InviterUsername   string `json:"inviter_username"`
	InviteeId         int    `json:"invitee_id"`
	InviteeUsername   string `json:"invitee_username"`
	BindRelation      bool   `json:"bind_relation"`
	RegistrationQuota int    `json:"registration_quota"`
	FirstTopUpQuota   int    `json:"first_topup_quota"`
	WalletUsageQuota  int    `json:"wallet_usage_quota"`
	InviteeQuota      int    `json:"invitee_quota"`
	RewardCount       int    `json:"reward_count"`
	UnverifiedLogs    int    `json:"unverified_logs"`
}

// BackfillAffiliateRelation uses the same event keys as automatic settlement.
// Preview performs no writes. Applying binds and credits atomically, so retrying
// a request or a failed transaction cannot award the same entitlement twice.
func BackfillAffiliateRelation(ctx context.Context, input AffiliateBackfillRequest, operatorID int, preview bool) (*AffiliateBackfillResult, error) {
	input.Reason = strings.TrimSpace(input.Reason)
	if input.InviterId <= 0 || input.InviteeId <= 0 || input.InviterId == input.InviteeId || utf8.RuneCountInString(input.Reason) < 2 || utf8.RuneCountInString(input.Reason) > 200 {
		return nil, common.NewMessage("Invalid parameters")
	}
	if !operation_setting.IsPaymentComplianceConfirmed() {
		return nil, common.NewMessage("Referral reward backfill requires confirmed compliance terms.")
	}
	var operator User
	if err := DB.WithContext(ctx).Select("id", "role", "status").First(&operator, operatorID).Error; err != nil {
		return nil, err
	}
	if operator.Role < common.RoleAdminUser || operator.Status != common.UserStatusEnabled {
		return nil, common.NewMessage("Access denied")
	}
	// Logs may be in a separate database. Read them before acquiring the main
	// transaction (also avoids a second connection with in-memory SQLite).
	now := common.GetTimestamp()
	var invitee User
	if err := DB.WithContext(ctx).Select("id", "created_at").First(&invitee, input.InviteeId).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, common.NewMessage("Referral user not found")
		}
		return nil, err
	}
	usageSetting := operation_setting.GetAffiliateUsageRewardSetting()
	var usageRewards []AffiliateReward
	unverified := 0
	if usageSetting.Active() && invitee.CreatedAt > 0 {
		var err error
		usageRewards, unverified, err = recoverAffiliateUsageRewards(ctx, input.InviteeId, input.InviterId, invitee.CreatedAt, now, usageSetting.RatePercent)
		if err != nil {
			return nil, err
		}
	}
	var pending []PendingAffiliateUsageReward
	if err := DB.WithContext(ctx).Where("invitee_id = ? AND inviter_id = ?", input.InviteeId, input.InviterId).Find(&pending).Error; err != nil {
		return nil, err
	}
	for _, item := range pending {
		usageRewards = append(usageRewards, AffiliateReward{EventKey: item.EventKey, InviterId: input.InviterId, InviteeId: input.InviteeId, Type: AffiliateRewardTypeWalletUsage, Quota: item.Quota, CreatedAt: item.SettledAt})
	}
	result := &AffiliateBackfillResult{UnverifiedLogs: unverified}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// A consistent lock order protects competing assignments. Ancestor locks
		// below also prevent two assignments from concurrently creating a cycle.
		ids := []int{input.InviterId, input.InviteeId}
		slices.Sort(ids)
		var users []User
		if err := lockForUpdate(tx).Select("id", "username", "status", "inviter_id", "created_at").Where("id IN ?", ids).Order("id").Find(&users).Error; err != nil {
			return err
		}
		if len(users) != 2 {
			return common.NewMessage("Referral user not found")
		}
		var inviter User
		for _, user := range users {
			if user.Id == input.InviteeId {
				invitee = user
			} else {
				inviter = user
			}
		}
		if inviter.Status != common.UserStatusEnabled || invitee.Status != common.UserStatusEnabled {
			return common.NewMessage("Referral users must be enabled")
		}
		if invitee.InviterId != 0 && invitee.InviterId != inviter.Id {
			return common.NewMessage("The invited user already has a different inviter")
		}
		visited := map[int]bool{invitee.Id: true}
		for ancestorID := inviter.Id; ancestorID > 0; {
			if visited[ancestorID] {
				return common.NewMessage("Referral relationships cannot form a cycle")
			}
			visited[ancestorID] = true
			var ancestor User
			if err := lockForUpdate(tx).Select("id", "inviter_id").Where("id = ?", ancestorID).Limit(1).Find(&ancestor).Error; err != nil {
				return err
			}
			ancestorID = ancestor.InviterId
		}
		// A detached relationship must never move previously paid/pending rewards
		// from a former inviter to a new one.
		var conflicts int64
		if err := tx.Model(&AffiliateReward{}).Where("invitee_id = ? AND inviter_id <> ?", invitee.Id, inviter.Id).Count(&conflicts).Error; err != nil {
			return err
		}
		if conflicts != 0 {
			return common.NewMessage("The invited user already has a different inviter")
		}
		if err := tx.Model(&PendingAffiliateUsageReward{}).Where("invitee_id = ? AND inviter_id <> ?", invitee.Id, inviter.Id).Count(&conflicts).Error; err != nil {
			return err
		}
		if conflicts != 0 {
			return common.NewMessage("The invited user already has a different inviter")
		}
		result.InviterId, result.InviterUsername = inviter.Id, inviter.Username
		result.InviteeId, result.InviteeUsername = invitee.Id, invitee.Username
		result.BindRelation = invitee.InviterId == 0
		rewards := make([]AffiliateReward, 0, len(usageRewards)+2)
		if common.QuotaForInviter > 0 {
			rewards = append(rewards, AffiliateReward{EventKey: fmt.Sprintf("registration:%d", invitee.Id), InviterId: inviter.Id, InviteeId: invitee.Id, Type: AffiliateRewardTypeRegistration, Quota: common.QuotaForInviter, SourceId: int64(invitee.Id)})
		}
		// Include refunded orders when locating the first paid top-up, so a later
		// successful order can never be misclassified as the user's first one.
		var firstTopUp TopUp
		if err := tx.Where("user_id = ? AND (amount > 0 OR credit_quota > 0) AND status IN ?", invitee.Id, []string{common.TopUpStatusSuccess, TopUpStatusRefundPending, TopUpStatusRefundConfirmed, TopUpStatusRefunded}).Order("complete_time, id").Limit(1).Find(&firstTopUp).Error; err != nil {
			return err
		}
		if firstTopUp.Id > 0 && firstTopUp.Status == common.TopUpStatusSuccess {
			credited, err := firstTopUp.creditedQuota()
			if err != nil {
				return err
			}
			quota := calculateInviteRechargeRebateQuota(credited)
			if quota > 0 {
				// Existing legacy first-top-up entries may use a different event key.
				var paid int64
				if err := tx.Model(&AffiliateReward{}).Where("invitee_id = ? AND type = ?", invitee.Id, AffiliateRewardTypeFirstTopUp).Count(&paid).Error; err != nil {
					return err
				}
				if paid == 0 {
					rewards = append(rewards, AffiliateReward{EventKey: fmt.Sprintf("first-topup:%d", firstTopUp.Id), InviterId: inviter.Id, InviteeId: invitee.Id, Type: AffiliateRewardTypeFirstTopUp, Quota: quota, SourceId: int64(firstTopUp.Id)})
				}
			}
		}
		rewards = append(rewards, usageRewards...)
		if result.BindRelation && common.QuotaForInvitee > 0 {
			result.InviteeQuota = common.QuotaForInvitee
			if err := common.ValidateWalletQuota(result.InviteeQuota); err != nil {
				return err
			}
		}
		if !preview && result.BindRelation {
			changed := tx.Model(&User{}).Where("id = ? AND inviter_id = 0", invitee.Id).Update("inviter_id", inviter.Id)
			if changed.Error != nil {
				return changed.Error
			}
			if changed.RowsAffected != 1 {
				return common.NewMessage("Referral relationship changed. Please try again.")
			}
		}
		if result.InviteeQuota > 0 {
			if !preview {
				credited := tx.Model(&User{}).Where("id = ? AND quota <= ?", invitee.Id, common.MaxWalletQuota-result.InviteeQuota).Update("quota", gorm.Expr("quota + ?", result.InviteeQuota))
				if credited.Error != nil {
					return credited.Error
				}
				if credited.RowsAffected != 1 {
					return ErrWalletQuotaLimitExceeded
				}
				if err := tx.Create(&BillingTransaction{EventKey: fmt.Sprintf("affiliate-invitee:%d", invitee.Id), UserId: invitee.Id, Type: BillingTypeAdminAdjustment, Quota: result.InviteeQuota, Reference: fmt.Sprintf("affiliate:%d", inviter.Id), Status: common.TopUpStatusSuccess, OperatorUserId: operatorID, CreatedAt: now, Detail: input.Reason}).Error; err != nil {
					return err
				}
			}
		}
		seen := make(map[string]bool)
		for _, reward := range rewards {
			if seen[reward.EventKey] {
				continue
			}
			seen[reward.EventKey] = true
			var existing AffiliateReward
			if err := tx.Select("id", "inviter_id", "invitee_id").Where("event_key = ?", reward.EventKey).Limit(1).Find(&existing).Error; err != nil {
				return err
			}
			if existing.Id != 0 {
				if existing.InviterId != inviter.Id || existing.InviteeId != invitee.Id {
					return common.NewMessage("Referral reward conflicts with an existing record")
				}
				continue
			}
			// Preserve saved outbox entitlements, even if the rate has since changed.
			var pending PendingAffiliateUsageReward
			if err := tx.Where("event_key = ?", reward.EventKey).Limit(1).Find(&pending).Error; err != nil {
				return err
			}
			if pending.Id != 0 {
				if pending.InviterId != inviter.Id || pending.InviteeId != invitee.Id {
					return common.NewMessage("Referral reward conflicts with an existing record")
				}
				reward.Quota, reward.CreatedAt = pending.Quota, pending.SettledAt
			}
			if err := common.ValidateWalletQuota(reward.Quota); err != nil {
				return err
			}
			if !preview {
				created, err := creditAffiliateRewardTx(tx, &reward)
				if err != nil {
					return err
				}
				if !created {
					continue
				}
			}
			switch reward.Type {
			case AffiliateRewardTypeRegistration:
				result.RegistrationQuota += reward.Quota
			case AffiliateRewardTypeFirstTopUp:
				result.FirstTopUpQuota += reward.Quota
			case AffiliateRewardTypeWalletUsage:
				if result.WalletUsageQuota > common.MaxWalletQuota-reward.Quota {
					return ErrWalletQuotaLimitExceeded
				}
				result.WalletUsageQuota += reward.Quota
			}
			result.RewardCount++
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if !preview {
		if err := invalidateUserCache(invitee.Id); err != nil {
			common.SysError("failed to invalidate user cache after referral backfill: " + err.Error())
		}
	}
	return result, nil
}

// recoverAffiliateUsageRewards only uses identifiable, settled wallet charges.
// Task submissions, subscription spending, and unidentifiable legacy logs are
// never treated as final wallet usage. Logs are paged using portable SQL so a
// separately configured log database (including ClickHouse) is supported.
func recoverAffiliateUsageRewards(ctx context.Context, inviteeID, inviterID int, joinedAt, now int64, rate float64) ([]AffiliateReward, int, error) {
	end := min(now, joinedAt+operation_setting.AffiliateUsageRewardDays*24*60*60-1)
	if end < joinedAt {
		return nil, 0, nil
	}
	var rewards []AffiliateReward
	skipped := 0
	var lastTime int64 = joinedAt
	lastID := 0
	for {
		var logs []Log
		err := LOG_DB.WithContext(ctx).Select("id", "created_at", "quota", "request_id", "other").Where("user_id = ? AND type = ? AND created_at >= ? AND created_at <= ? AND quota > 0", inviteeID, LogTypeConsume, joinedAt, end).
			Where("created_at > ? OR (created_at = ? AND id > ?)", lastTime, lastTime, lastID).Order("created_at, id").Limit(500).Find(&logs).Error
		if err != nil {
			return nil, 0, err
		}
		for _, log := range logs {
			var other struct {
				BillingSource string `json:"billing_source"`
				TaskID        string `json:"task_id"`
				IsTask        bool   `json:"is_task"`
			}
			if err := common.UnmarshalJsonStr(log.Other, &other); err != nil {
				skipped++
				continue
			}
			if other.TaskID != "" || other.IsTask || other.BillingSource == "subscription" {
				continue
			}
			if other.BillingSource != "wallet" || log.RequestId == "" {
				skipped++
				continue
			}
			quota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(int64(log.Quota)).Mul(decimal.NewFromFloat(rate)).Shift(-2).Truncate(0))
			if err != nil {
				return nil, 0, err
			}
			if quota > 0 {
				rewards = append(rewards, AffiliateReward{EventKey: "wallet-usage:request:" + log.RequestId, InviterId: inviterID, InviteeId: inviteeID, Type: AffiliateRewardTypeWalletUsage, Quota: quota, CreatedAt: log.CreatedAt})
			}
		}
		if len(logs) < 500 {
			break
		}
		last := logs[len(logs)-1]
		lastTime, lastID = last.CreatedAt, last.Id
	}
	var tasks []Task
	if err := DB.WithContext(ctx).Select("task_id", "quota", "finish_time", "private_data").Where("user_id = ? AND status = ? AND finish_time >= ? AND finish_time <= ? AND quota > 0", inviteeID, TaskStatusSuccess, joinedAt, end).Find(&tasks).Error; err != nil {
		return nil, 0, err
	}
	for _, task := range tasks {
		if task.TaskID == "" || task.PrivateData.BillingSource == "subscription" || task.PrivateData.SubscriptionId > 0 {
			continue
		}
		quota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(int64(task.Quota)).Mul(decimal.NewFromFloat(rate)).Shift(-2).Truncate(0))
		if err != nil {
			return nil, 0, err
		}
		if quota > 0 {
			rewards = append(rewards, AffiliateReward{EventKey: "wallet-usage:task:" + task.TaskID, InviterId: inviterID, InviteeId: inviteeID, Type: AffiliateRewardTypeWalletUsage, Quota: quota, CreatedAt: task.FinishTime})
		}
	}
	var midjourney []Midjourney
	if err := DB.WithContext(ctx).Select("id", "quota", "submit_time", "finish_time").Where("user_id = ? AND status = ? AND quota > 0", inviteeID, TaskStatusSuccess).Find(&midjourney).Error; err != nil {
		return nil, 0, err
	}
	for _, task := range midjourney {
		// Midjourney charges on submission and its upstream timestamps are
		// normally milliseconds. Use the same entitlement date as charging.
		settledAt := task.SubmitTime
		if settledAt == 0 {
			settledAt = task.FinishTime
		}
		if settledAt >= 1_000_000_000_000 {
			settledAt /= 1000
		}
		if settledAt < joinedAt || settledAt > end {
			continue
		}
		quota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(int64(task.Quota)).Mul(decimal.NewFromFloat(rate)).Shift(-2).Truncate(0))
		if err != nil {
			return nil, 0, err
		}
		if quota > 0 {
			rewards = append(rewards, AffiliateReward{EventKey: fmt.Sprintf("wallet-usage:midjourney:%d", task.Id), InviterId: inviterID, InviteeId: inviteeID, Type: AffiliateRewardTypeWalletUsage, Quota: quota, CreatedAt: settledAt})
		}
	}
	return rewards, skipped, nil
}
