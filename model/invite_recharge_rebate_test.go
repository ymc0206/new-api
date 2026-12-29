package model

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func enablePaymentComplianceForInviteRebateTest(t *testing.T) {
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

func configureInviteRechargeRebateForTest(t *testing.T, ratio float64, quotaPerUnit float64) {
	t.Helper()
	originalRatio := common.InviteRechargeRebateRatio
	originalQuotaPerUnit := common.QuotaPerUnit
	t.Cleanup(func() {
		common.InviteRechargeRebateRatio = originalRatio
		common.QuotaPerUnit = originalQuotaPerUnit
	})
	common.InviteRechargeRebateRatio = ratio
	common.QuotaPerUnit = quotaPerUnit
}

func insertInviteRebateUser(t *testing.T, id int, username string, inviterId int) {
	t.Helper()
	require.NoError(t, DB.Create(&User{
		Id:        id,
		Username:  username,
		Status:    common.UserStatusEnabled,
		AffCode:   username + "_aff",
		InviterId: inviterId,
	}).Error)
}

func insertInviteRebateTopUp(t *testing.T, tradeNo string, userId int, amount int64) {
	t.Helper()
	require.NoError(t, DB.Create(&TopUp{
		UserId:          userId,
		Amount:          amount,
		Money:           float64(amount),
		TradeNo:         tradeNo,
		PaymentMethod:   "alipay",
		PaymentProvider: PaymentProviderEpay,
		CreateTime:      time.Now().Unix(),
		Status:          common.TopUpStatusPending,
	}).Error)
}

func getInviteRebateUser(t *testing.T, id int) User {
	t.Helper()
	var user User
	require.NoError(t, DB.Where("id = ?", id).First(&user).Error)
	return user
}

func TestInviteRechargeRebate_FirstTopUpOnly(t *testing.T) {
	truncateTables(t)
	enablePaymentComplianceForInviteRebateTest(t)
	configureInviteRechargeRebateForTest(t, 0.2, 100)

	insertInviteRebateUser(t, 1, "rebate_inviter", 0)
	insertInviteRebateUser(t, 2, "rebate_invitee", 1)
	insertInviteRebateTopUp(t, "rebate-first", 2, 10)

	_, err := RechargeEpay("rebate-first", "alipay", "127.0.0.1")
	require.NoError(t, err)

	invitee := getInviteRebateUser(t, 2)
	inviter := getInviteRebateUser(t, 1)
	assert.Equal(t, 1000, invitee.Quota)
	assert.Equal(t, 200, inviter.AffQuota)
	assert.Equal(t, 200, inviter.AffHistoryQuota)
	var rewardCount int64
	require.NoError(t, DB.Model(&AffiliateReward{}).Where("inviter_id = ?", 1).Count(&rewardCount).Error)
	assert.EqualValues(t, 1, rewardCount)

	insertInviteRebateTopUp(t, "rebate-second", 2, 20)
	_, err = RechargeEpay("rebate-second", "alipay", "127.0.0.1")
	require.NoError(t, err)

	invitee = getInviteRebateUser(t, 2)
	inviter = getInviteRebateUser(t, 1)
	assert.Equal(t, 3000, invitee.Quota)
	assert.Equal(t, 200, inviter.AffQuota)
	assert.Equal(t, 200, inviter.AffHistoryQuota)
	require.NoError(t, DB.Model(&AffiliateReward{}).Where("inviter_id = ?", 1).Count(&rewardCount).Error)
	assert.EqualValues(t, 1, rewardCount)
}

func TestInviteRechargeRebate_NoInviterNoRebate(t *testing.T) {
	truncateTables(t)
	enablePaymentComplianceForInviteRebateTest(t)
	configureInviteRechargeRebateForTest(t, 0.5, 100)

	insertInviteRebateUser(t, 3, "rebate_solo", 0)
	insertInviteRebateTopUp(t, "rebate-solo-first", 3, 10)

	_, err := RechargeEpay("rebate-solo-first", "alipay", "127.0.0.1")
	require.NoError(t, err)

	user := getInviteRebateUser(t, 3)
	assert.Equal(t, 1000, user.Quota)
	assert.Zero(t, user.AffQuota)
	assert.Zero(t, user.AffHistoryQuota)
}

func TestInviteRechargeRebateAcrossDatabases(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			dsn := os.Getenv("TEST_MYSQL_DSN")
			if dialect == "postgres" {
				dsn = os.Getenv("TEST_POSTGRES_DSN")
			}
			if dialect == "sqlite" {
				dsn = "local"
				oldPath := common.SQLitePath
				common.SQLitePath = filepath.Join(t.TempDir(), "recharge.db")
				t.Cleanup(func() { common.SQLitePath = oldPath })
			}
			if dsn == "" {
				t.Skip("isolated database DSN is not configured")
			}
			t.Setenv("INVITE_RECHARGE_TEST_DSN", dsn)
			db, databaseType, err := chooseDB("INVITE_RECHARGE_TEST_DSN", false)
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(4)
			if dialect == "sqlite" {
				sqlDB.SetMaxOpenConns(1)
			}
			oldDB, oldLogDB := DB, LOG_DB
			oldType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
			DB, LOG_DB = db, db
			common.SetDatabaseTypes(databaseType, databaseType)
			initCol()
			t.Cleanup(func() {
				DB, LOG_DB = oldDB, oldLogDB
				common.SetDatabaseTypes(oldType, oldLogType)
				initCol()
				assert.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.AutoMigrate(&User{}, &TopUp{}, &Redemption{}, &RedemptionBatchClaim{}, &BillingTransaction{}, &AffiliateReward{}, &Log{}))
			enablePaymentComplianceForInviteRebateTest(t)
			configureInviteRechargeRebateForTest(t, 0.1, 100)

			for _, first := range []string{"admin", "redemption", "online"} {
				t.Run(first+"_first_with_replays", func(t *testing.T) {
					setupRechargeSourceFixture(t)
					recharge := map[string]func() error{
						"admin": func() error {
							_, _, _, err := AdjustUserQuotaWithBilling(2, 1000, "add", 1, "recharge-admin")
							return err
						},
						"redemption": func() error { _, err := Redeem("recharge-code", 2); return err },
						"online":     func() error { _, err := RechargeEpay("recharge-online", "alipay", "127.0.0.1"); return err },
					}
					require.NoError(t, recharge[first]())
					assert.Equal(t, 100, getInviteRebateUser(t, 1).AffQuota)
					if first == "redemption" {
						require.ErrorIs(t, recharge[first](), ErrRedemptionUsed)
					} else {
						require.NoError(t, recharge[first]())
					}
					for _, next := range []string{"admin", "redemption", "online"} {
						if next != first {
							require.NoError(t, recharge[next]())
						}
					}
					assert.Equal(t, 3000, getInviteRebateUser(t, 2).Quota)
					assert.Equal(t, 100, getInviteRebateUser(t, 1).AffHistoryQuota)
					var rewards []AffiliateReward
					require.NoError(t, DB.Find(&rewards).Error)
					require.Len(t, rewards, 1)
					assert.Equal(t, AffiliateRewardTypeFirstTopUp, rewards[0].Type)
					assert.Equal(t, 100, rewards[0].Quota)
				})
			}
			t.Run("adjustments_are_not_recharges", func(t *testing.T) {
				setupRechargeSourceFixture(t)
				for _, operation := range []struct {
					mode  string
					value int
				}{{"override", 500}, {"subtract", 500}, {"add", 0}} {
					_, _, _, err := AdjustUserQuotaWithBilling(2, operation.value, operation.mode, 1, "adjust-"+operation.mode)
					require.NoError(t, err)
				}
				assert.Zero(t, getInviteRebateUser(t, 1).AffQuota)
				_, _, _, err := AdjustUserQuotaWithBilling(2, 1000, "add", 1, "real-recharge")
				require.NoError(t, err)
				assert.Equal(t, 100, getInviteRebateUser(t, 1).AffQuota)
			})
			for _, history := range []string{"admin", "redemption", "deleted_redemption", "online", "credited_only", "legacy_reward"} {
				t.Run("history_"+history, func(t *testing.T) {
					setupRechargeSourceFixture(t)
					switch history {
					case "admin":
						require.NoError(t, DB.Create(&BillingTransaction{EventKey: "historical-add", UserId: 2, Type: BillingTypeAdminAdjustment, Quota: 1000, Detail: "add", Status: "success"}).Error)
					case "redemption", "deleted_redemption":
						require.NoError(t, DB.Model(&Redemption{}).Where(commonKeyCol+" = ?", "recharge-code").Updates(map[string]any{"status": common.RedemptionCodeStatusUsed, "used_user_id": 2}).Error)
						if history == "deleted_redemption" {
							require.NoError(t, DB.Where(commonKeyCol+" = ?", "recharge-code").Delete(&Redemption{}).Error)
						}
					case "online":
						require.NoError(t, DB.Model(&TopUp{}).Where("trade_no = ?", "recharge-online").Update("status", common.TopUpStatusSuccess).Error)
					case "credited_only":
						result := DB.Model(&TopUp{}).Where("trade_no = ?", "recharge-online").Updates(map[string]any{
							"status": common.TopUpStatusSuccess, "amount": 0, "credit_quota": 125,
						})
						require.NoError(t, result.Error)
						require.EqualValues(t, 1, result.RowsAffected)
					case "legacy_reward":
						require.NoError(t, DB.Create(&AffiliateReward{EventKey: "first-topup:998", InviterId: 1, InviteeId: 2, Type: AffiliateRewardTypeFirstTopUp, Quota: 70, SourceId: 998}).Error)
					}
					_, _, _, err := AdjustUserQuotaWithBilling(2, 1000, "add", 1, "after-history")
					require.NoError(t, err)
					assert.Zero(t, getInviteRebateUser(t, 1).AffQuota, "historical recharges must not qualify again")
				})
			}
			for _, disabled := range []string{"ratio", "compliance", "inviter"} {
				t.Run("disabled_"+disabled, func(t *testing.T) {
					setupRechargeSourceFixture(t)
					switch disabled {
					case "ratio":
						common.InviteRechargeRebateRatio = 0
					case "compliance":
						operation_setting.GetPaymentSetting().ComplianceConfirmed = false
					case "inviter":
						require.NoError(t, DB.Model(&User{}).Where("id = ?", 2).Update("inviter_id", 0).Error)
					}
					t.Cleanup(func() {
						common.InviteRechargeRebateRatio = 0.1
						operation_setting.GetPaymentSetting().ComplianceConfirmed = true
					})
					_, err := Redeem("recharge-code", 2)
					require.NoError(t, err)
					common.InviteRechargeRebateRatio = 0.1
					operation_setting.GetPaymentSetting().ComplianceConfirmed = true
					_, _, _, err = AdjustUserQuotaWithBilling(2, 1000, "add", 1, "later-recharge")
					require.NoError(t, err)
					assert.Zero(t, getInviteRebateUser(t, 1).AffQuota)
				})
			}
			t.Run("failed_recharge_rolls_back_reward", func(t *testing.T) {
				setupRechargeSourceFixture(t)
				const callback = "test:fail_recharge_reward"
				require.NoError(t, DB.Callback().Create().Before("gorm:create").Register(callback, func(tx *gorm.DB) {
					if tx.Statement.Table == "affiliate_rewards" {
						tx.AddError(errors.New("reward write failed"))
					}
				}))
				t.Cleanup(func() { _ = DB.Callback().Create().Remove(callback) })
				_, err := Redeem("recharge-code", 2)
				require.ErrorIs(t, err, ErrRedeemFailed)
				_, _, _, err = AdjustUserQuotaWithBilling(2, 1000, "add", 1, "retryable-add")
				require.Error(t, err)
				_, err = RechargeEpay("recharge-online", "alipay", "127.0.0.1")
				require.Error(t, err)
				assert.Zero(t, getInviteRebateUser(t, 2).Quota)
				assert.Zero(t, getInviteRebateUser(t, 1).AffQuota)
				require.NoError(t, DB.Callback().Create().Remove(callback))
				_, err = Redeem("recharge-code", 2)
				require.NoError(t, err, "failed redemption must remain redeemable")
				assert.Equal(t, 100, getInviteRebateUser(t, 1).AffQuota)
			})
			t.Run("concurrent_sources_reward_once", func(t *testing.T) {
				setupRechargeSourceFixture(t)
				start := make(chan struct{})
				errors := make(chan error, 3)
				var wg sync.WaitGroup
				for _, action := range []func() error{
					func() error {
						_, _, _, err := AdjustUserQuotaWithBilling(2, 1000, "add", 1, "concurrent-admin")
						return err
					},
					func() error { _, err := Redeem("recharge-code", 2); return err },
					func() error { _, err := RechargeEpay("recharge-online", "alipay", "127.0.0.1"); return err },
				} {
					wg.Go(func() { <-start; errors <- action() })
				}
				close(start)
				wg.Wait()
				close(errors)
				for err := range errors {
					require.NoError(t, err)
				}
				assert.Equal(t, 3000, getInviteRebateUser(t, 2).Quota)
				assert.Equal(t, 100, getInviteRebateUser(t, 1).AffQuota)
			})
		})
	}
}

func setupRechargeSourceFixture(t *testing.T) {
	// Only the matrix's dedicated database is active here.
	t.Helper()
	for _, table := range []any{&AffiliateReward{}, &BillingTransaction{}, &RedemptionBatchClaim{}, &Redemption{}, &TopUp{}, &Log{}, &User{}} {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(table).Error, fmt.Sprintf("clear %T", table))
	}
	insertInviteRebateUser(t, 1, "recharge-inviter", 0)
	insertInviteRebateUser(t, 2, "recharge-invitee", 1)
	insertInviteRebateTopUp(t, "recharge-online", 2, 10)
	code := &Redemption{Key: "recharge-code", Quota: 1000, Status: common.RedemptionCodeStatusEnabled}
	require.NoError(t, DB.Create(code).Error)
}
