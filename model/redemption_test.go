package model

import (
	"bytes"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/internal/testdb"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func TestSearchRedemptionsFiltersAndPaginates(t *testing.T) {
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	})

	now := common.GetTimestamp()
	redemptions := []Redemption{
		{Id: 1, Name: "alpha-active", Key: "00000000000000000000000000000001", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: 0},
		{Id: 2, Name: "alpha-future", Key: "00000000000000000000000000000002", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now + 3600},
		{Id: 3, Name: "alpha-expired", Key: "00000000000000000000000000000003", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now - 10},
		{Id: 4, Name: "beta-disabled", Key: "00000000000000000000000000000004", Status: common.RedemptionCodeStatusDisabled, ExpiredTime: 0},
		{Id: 5, Name: "beta-used", Key: "00000000000000000000000000000005", Status: common.RedemptionCodeStatusUsed, ExpiredTime: 0},
	}
	require.NoError(t, DB.Create(&redemptions).Error)

	tests := []struct {
		name      string
		keyword   string
		status    string
		startIdx  int
		num       int
		wantTotal int64
		wantIds   []int
	}{
		{
			name:      "no filters returns all rows",
			num:       10,
			wantTotal: 5,
			wantIds:   []int{5, 4, 3, 2, 1},
		},
		{
			name:      "keyword filters by name prefix",
			keyword:   "alpha",
			num:       10,
			wantTotal: 3,
			wantIds:   []int{3, 2, 1},
		},
		{
			name:      "enabled status excludes expired rows",
			status:    "1",
			num:       10,
			wantTotal: 2,
			wantIds:   []int{2, 1},
		},
		{
			name:      "expired status returns enabled expired rows",
			status:    "expired",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{3},
		},
		{
			name:      "disabled status",
			status:    "2",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{4},
		},
		{
			name:      "used status",
			status:    "3",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{5},
		},
		{
			name:      "pagination keeps unpaged total",
			startIdx:  1,
			num:       2,
			wantTotal: 5,
			wantIds:   []int{4, 3},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rows, total, err := SearchRedemptions(tt.keyword, tt.status, tt.startIdx, tt.num)
			require.NoError(t, err)
			assert.Equal(t, tt.wantTotal, total)
			gotIds := make([]int, 0, len(rows))
			for _, row := range rows {
				gotIds = append(gotIds, row.Id)
			}
			assert.Equal(t, tt.wantIds, gotIds)
		})
	}
}

func setupRedeemFixture(t *testing.T, quota int) (userId int, key string) {
	t.Helper()
	require.NoError(t, DB.AutoMigrate(&Redemption{}, &RedemptionBatchClaim{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&RedemptionBatchClaim{}).Error)
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&RedemptionBatchClaim{}).Error)
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
		DB.Exec("DELETE FROM users")
		DB.Exec("DELETE FROM logs")
	})

	user := &User{Username: "redeem-user", Password: "password", Status: common.UserStatusEnabled, Quota: 0}
	require.NoError(t, DB.Create(user).Error)

	key = "10000000000000000000000000000001"
	redemption := &Redemption{
		Name:        "redeem-test",
		Key:         key,
		Status:      common.RedemptionCodeStatusEnabled,
		Quota:       quota,
		CreatedTime: common.GetTimestamp(),
	}
	require.NoError(t, DB.Create(redemption).Error)
	return user.Id, key
}

func TestRedeemCreditsQuotaExactlyOnce(t *testing.T) {
	userId, key := setupRedeemFixture(t, 500)

	quota, err := Redeem(key, userId)
	require.NoError(t, err)
	assert.Equal(t, 500, quota)

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 500, user.Quota)

	var redemption Redemption
	require.NoError(t, DB.First(&redemption, "name = ?", "redeem-test").Error)
	assert.Equal(t, common.RedemptionCodeStatusUsed, redemption.Status)
	assert.Equal(t, userId, redemption.UsedUserId)

	// Redeeming the same code again must fail and must not credit quota.
	_, err = Redeem(key, userId)
	require.ErrorIs(t, err, ErrRedemptionUsed)
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 500, user.Quota)
}

func TestRedeemRejectsWalletOverflow(t *testing.T) {
	userId, key := setupRedeemFixture(t, 11)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", userId).Update("quota", common.MaxWalletQuota-10).Error)

	_, err := Redeem(key, userId)
	require.ErrorIs(t, err, ErrRedeemFailed)

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, common.MaxWalletQuota-10, user.Quota)

	var redemption Redemption
	require.NoError(t, DB.First(&redemption, "key = ?", key).Error)
	assert.Equal(t, common.RedemptionCodeStatusEnabled, redemption.Status)
}

func TestRedemptionQuotaRejectsWalletOverflow(t *testing.T) {
	setupRedeemFixture(t, 500)

	redemption := &Redemption{
		Name:        "overflow-redemption",
		Key:         "10000000000000000000000000000002",
		Status:      common.RedemptionCodeStatusEnabled,
		Quota:       common.MaxWalletQuota + 1,
		CreatedTime: common.GetTimestamp(),
	}
	require.Error(t, redemption.Insert())
}

// Exactly one of several concurrent redeems of the same code may win, and
// quota must be credited exactly once.
func TestRedeemConcurrentSingleSuccess(t *testing.T) {
	userId, key := setupRedeemFixture(t, 300)

	const goroutines = 5
	successes := make([]bool, goroutines)
	var wg sync.WaitGroup
	wg.Add(goroutines)
	for i := range goroutines {
		go func(idx int) {
			defer wg.Done()
			if _, err := Redeem(key, userId); err == nil {
				successes[idx] = true
			}
		}(i)
	}
	wg.Wait()

	successCount := 0
	for _, ok := range successes {
		if ok {
			successCount++
		}
	}
	assert.Equal(t, 1, successCount, "exactly one concurrent redeem should succeed")

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 300, user.Quota, "quota must be credited exactly once")
}

func setupBatchRedeemFixture(t *testing.T) (users []User) {
	t.Helper()
	require.NoError(t, DB.AutoMigrate(&Redemption{}, &RedemptionBatchClaim{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&RedemptionBatchClaim{}).Error)
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	DB.Exec("DELETE FROM users")
	DB.Exec("DELETE FROM logs")
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&RedemptionBatchClaim{}).Error)
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
		DB.Exec("DELETE FROM users")
		DB.Exec("DELETE FROM logs")
	})

	users = []User{
		{Username: "batch-redeem-user-1", Password: "password", Status: common.UserStatusEnabled, AffCode: "batch-user-1"},
		{Username: "batch-redeem-user-2", Password: "password", Status: common.UserStatusEnabled, AffCode: "batch-user-2"},
	}
	require.NoError(t, DB.Create(&users).Error)
	return users
}

func createBatchCodes(t *testing.T, batchId string, limitOnePerUser bool, count int, quota int) []Redemption {
	t.Helper()
	redemptions := make([]Redemption, count)
	for i := range redemptions {
		redemptions[i] = Redemption{
			Name:            "batch-" + batchId,
			Key:             common.GetUUID(),
			Status:          common.RedemptionCodeStatusEnabled,
			Quota:           quota,
			CreatedTime:     common.GetTimestamp(),
			BatchId:         batchId,
			LimitOnePerUser: limitOnePerUser,
		}
	}
	require.NoError(t, DB.Create(&redemptions).Error)
	return redemptions
}

func TestRedeemBatchLimit(t *testing.T) {
	users := setupBatchRedeemFixture(t)
	limitedBatch := createBatchCodes(t, "limited-batch", true, 3, 100)
	otherBatch := createBatchCodes(t, "other-batch", true, 1, 100)
	unlimitedBatch := createBatchCodes(t, "unlimited-batch", false, 2, 100)

	_, err := Redeem(limitedBatch[0].Key, users[0].Id)
	require.NoError(t, err)
	_, err = Redeem(limitedBatch[1].Key, users[0].Id)
	require.ErrorIs(t, err, ErrRedemptionBatchLimit, "same user must not redeem a second code from the same limited batch")

	_, err = Redeem(limitedBatch[1].Key, users[1].Id)
	require.NoError(t, err, "another user may redeem one code from the same batch")
	_, err = Redeem(otherBatch[0].Key, users[0].Id)
	require.NoError(t, err, "the same user may redeem a code from another batch")
	_, err = Redeem(unlimitedBatch[0].Key, users[0].Id)
	require.NoError(t, err)
	_, err = Redeem(unlimitedBatch[1].Key, users[0].Id)
	require.NoError(t, err, "an unlimited batch may be redeemed more than once")

	var firstUser User
	require.NoError(t, DB.First(&firstUser, users[0].Id).Error)
	assert.Equal(t, 400, firstUser.Quota)
	var claims int64
	require.NoError(t, DB.Model(&RedemptionBatchClaim{}).Where("user_id = ?", users[0].Id).Count(&claims).Error)
	assert.Equal(t, int64(2), claims)
}

func TestRedeemReturnsActionableBusinessErrors(t *testing.T) {
	userId, key := setupRedeemFixture(t, 100)

	_, err := Redeem("missing-redemption-code", userId)
	require.ErrorIs(t, err, ErrRedemptionInvalid)

	require.NoError(t, DB.Model(&Redemption{}).Where("key = ?", key).Update("expired_time", common.GetTimestamp()-1).Error)
	_, err = Redeem(key, userId)
	require.ErrorIs(t, err, ErrRedemptionExpired)

	_, err = Redeem("", userId)
	require.ErrorIs(t, err, ErrRedemptionNotProvided)
}

func TestRedeemConcurrentDifferentCodesInLimitedBatch(t *testing.T) {
	users := setupBatchRedeemFixture(t)
	codes := createBatchCodes(t, "concurrent-batch", true, 5, 250)

	successes := make([]bool, len(codes))
	var wg sync.WaitGroup
	wg.Add(len(codes))
	for i := range codes {
		go func(idx int) {
			defer wg.Done()
			if _, err := Redeem(codes[idx].Key, users[0].Id); err == nil {
				successes[idx] = true
			}
		}(i)
	}
	wg.Wait()

	successCount := 0
	for _, success := range successes {
		if success {
			successCount++
		}
	}
	assert.Equal(t, 1, successCount)

	var user User
	require.NoError(t, DB.First(&user, users[0].Id).Error)
	assert.Equal(t, 250, user.Quota)
}

func TestCreateRedemptionsCreatesOneAtomicBatch(t *testing.T) {
	setupBatchRedeemFixture(t)
	request := &Redemption{
		UserId:          7,
		Name:            "summer-campaign",
		Quota:           500,
		Count:           3,
		LimitOnePerUser: true,
	}

	keys, err := CreateRedemptions(request)
	require.NoError(t, err)
	require.Len(t, keys, 3)

	var redemptions []Redemption
	require.NoError(t, DB.Where("name = ?", request.Name).Order("id").Find(&redemptions).Error)
	require.Len(t, redemptions, 3)
	batchId := redemptions[0].BatchId
	assert.NotEmpty(t, batchId)
	for i, redemption := range redemptions {
		assert.Equal(t, batchId, redemption.BatchId)
		assert.True(t, redemption.LimitOnePerUser)
		assert.Equal(t, keys[i], redemption.Key)
	}
}

func TestBatchDeleteRedemptions(t *testing.T) {
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	})

	redemptions := []Redemption{
		{Name: "batch-delete-1", Key: common.GetUUID(), Status: common.RedemptionCodeStatusEnabled},
		{Name: "batch-delete-2", Key: common.GetUUID(), Status: common.RedemptionCodeStatusEnabled},
		{Name: "batch-keep", Key: common.GetUUID(), Status: common.RedemptionCodeStatusEnabled},
	}
	require.NoError(t, DB.Create(&redemptions).Error)

	count, err := BatchDeleteRedemptions([]int{redemptions[0].Id, redemptions[1].Id, redemptions[0].Id})
	require.NoError(t, err)
	assert.Equal(t, int64(2), count)

	var remaining []Redemption
	require.NoError(t, DB.Order("id").Find(&remaining).Error)
	require.Len(t, remaining, 1)
	assert.Equal(t, redemptions[2].Id, remaining[0].Id)
}

func TestBatchDeleteRedemptionsRejectsInvalidIDs(t *testing.T) {
	_, err := BatchDeleteRedemptions(nil)
	require.Error(t, err)

	_, err = BatchDeleteRedemptions([]int{0})
	require.Error(t, err)

	_, err = BatchDeleteRedemptions(make([]int, 1001))
	require.Error(t, err)
}

type redemptionBeforeRandom struct {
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

func (redemptionBeforeRandom) TableName() string { return "redemptions" }

type redemptionClaimBeforeRandom struct {
	Id           int    `json:"id"`
	BatchId      string `json:"batch_id" gorm:"type:varchar(32);uniqueIndex:idx_redemption_batch_user,priority:1"`
	UserId       int    `json:"user_id" gorm:"uniqueIndex:idx_redemption_batch_user,priority:2"`
	RedemptionId int    `json:"redemption_id" gorm:"index"`
	CreatedTime  int64  `json:"created_time" gorm:"bigint"`
}

func (redemptionClaimBeforeRandom) TableName() string { return "redemption_batch_claims" }

func TestRandomRedemptionDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%t", dialect, upgrade), func(t *testing.T) {
				dsn := os.Getenv("TEST_MYSQL_DSN")
				dbType := common.DatabaseTypeMySQL
				if dialect == "postgres" {
					dsn = os.Getenv("TEST_POSTGRES_DSN")
					dbType = common.DatabaseTypePostgreSQL
				}
				if dialect == "sqlite" {
					dsn = "local"
					dbType = common.DatabaseTypeSQLite
					oldPath := common.SQLitePath
					common.SQLitePath = filepath.Join(t.TempDir(), "packets.db")
					t.Cleanup(func() { common.SQLitePath = oldPath })
				}
				if dsn == "" {
					t.Skip("test database DSN is not configured")
				}
				if dialect != "sqlite" {
					dsn = testdb.IsolatedDSN(t, dialect)
				}
				t.Setenv("PACKET_TEST_DSN", dsn)
				db, _, err := chooseDB("PACKET_TEST_DSN", false)
				require.NoError(t, err)
				sqlDB, err := db.DB()
				require.NoError(t, err)
				if dialect == "sqlite" {
					sqlDB.SetMaxOpenConns(1)
				} else {
					sqlDB.SetMaxOpenConns(8)
				}
				oldDB, oldLogDB := DB, LOG_DB
				oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
				oldUnit := common.QuotaPerUnit
				oldCurrency := *operation_setting.GetGeneralSetting()
				oldExchange := operation_setting.USDExchangeRate
				DB, LOG_DB = db, db
				common.SetDatabaseTypes(dbType, dbType)
				initCol()
				common.QuotaPerUnit = 100
				operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeCNY
				operation_setting.USDExchangeRate = 2
				tables := []any{&RedemptionBatchClaim{}, &Redemption{}, &User{}, &Log{}, &AffiliateReward{}, &TopUp{}, &BillingTransaction{}}
				t.Cleanup(func() {
					assert.NoError(t, db.Migrator().DropTable(tables...))
					assert.NoError(t, sqlDB.Close())
					DB, LOG_DB = oldDB, oldLogDB
					common.SetDatabaseTypes(oldMain, oldLog)
					initCol()
					common.QuotaPerUnit = oldUnit
					*operation_setting.GetGeneralSetting() = oldCurrency
					operation_setting.USDExchangeRate = oldExchange
				})
				for _, table := range tables {
					require.False(t, db.Migrator().HasTable(table), "use an empty isolated test database")
				}
				var version string
				versionSQL := "SELECT version()"
				if dialect == "sqlite" {
					versionSQL = "SELECT sqlite_version()"
				}
				require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
				t.Logf("database version: %s", version)
				if upgrade {
					require.NoError(t, db.AutoMigrate(&redemptionBeforeRandom{}, &redemptionClaimBeforeRandom{}))
					require.NoError(t, db.Create(&redemptionBeforeRandom{Id: 90, Name: "existing", Key: "existing-code", Quota: 125, Status: common.RedemptionCodeStatusUsed, UsedUserId: 42, BatchId: "existing-batch"}).Error)
					require.NoError(t, db.Create(&redemptionClaimBeforeRandom{BatchId: "existing-batch", UserId: 42, RedemptionId: 90}).Error)
				}
				for range 2 {
					require.NoError(t, db.AutoMigrate(&Redemption{}, &RedemptionBatchClaim{}))
				}
				require.NoError(t, db.AutoMigrate(&User{}, &Log{}, &AffiliateReward{}, &TopUp{}, &BillingTransaction{}))
				if upgrade {
					var existing Redemption
					require.NoError(t, db.First(&existing, 90).Error)
					assert.Equal(t, 125, existing.Quota)
					assert.Equal(t, 42, existing.UsedUserId)
					assert.False(t, existing.RandomAmount)
					assert.Error(t, db.Create(&Redemption{Key: "existing-code"}).Error, "code uniqueness survives migration")
					result := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&RedemptionBatchClaim{BatchId: "existing-batch", UserId: 42})
					require.NoError(t, result.Error)
					assert.Zero(t, result.RowsAffected, "batch uniqueness survives migration")
				}
				users := make([]User, 12)
				for i := range users {
					users[i] = User{Username: fmt.Sprintf("packet-user-%d", i), Password: "unused", AffCode: fmt.Sprintf("packet%d", i), Status: common.UserStatusEnabled}
				}
				require.NoError(t, db.Create(&users).Error)
				packet := &Redemption{Name: "packet", RandomAmount: true, Count: 1, TotalAmount: 50, TotalCount: 10, MaxAmount: 10}
				keys, err := CreateRedemptions(packet)
				require.NoError(t, err)
				require.Len(t, keys, 1)
				assert.Equal(t, 2500, packet.Quota)
				// Both balance and currency snapshots must survive later setting changes.
				operation_setting.USDExchangeRate = 4
				var stored Redemption
				require.NoError(t, db.Where(commonKeyCol+" = ?", keys[0]).First(&stored).Error)
				stale := stored
				// A wallet-limit failure must roll back the unique claim and the draw.
				require.NoError(t, db.Model(&users[0]).Update("quota", common.MaxWalletQuota).Error)
				_, err = Redeem(keys[0], users[0].Id)
				require.Error(t, err)
				var claims int64
				require.NoError(t, db.Model(&RedemptionBatchClaim{}).Where("redemption_id = ?", stored.Id).Count(&claims).Error)
				assert.Zero(t, claims)
				require.NoError(t, db.Model(&users[0]).Update("quota", 0).Error)
				// Concurrent submissions by one user still create one credit.
				quotas := make([]int, 4)
				var wg sync.WaitGroup
				for i := range quotas {
					wg.Go(func() { quotas[i], _ = Redeem(keys[0], users[0].Id) })
				}
				wg.Wait()
				successes := 0
				for _, quota := range quotas {
					if quota > 0 {
						successes++
					}
				}
				assert.Equal(t, 1, successes)
				_, err = Redeem(keys[0], users[0].Id)
				require.ErrorIs(t, err, ErrRedemptionBatchLimit)
				// Distinct users race for the remaining nine shares.
				outcomes := make([]int, len(users)-1)
				for i := range outcomes {
					wg.Go(func() { outcomes[i], _ = Redeem(keys[0], users[i+1].Id) })
				}
				wg.Wait()
				require.NoError(t, db.First(&stored, stored.Id).Error)
				assert.Equal(t, 10, stored.ClaimedCount)
				assert.Equal(t, 50, stored.ClaimedAmount)
				assert.Equal(t, common.RedemptionCodeStatusUsed, stored.Status)
				var received []RedemptionBatchClaim
				require.NoError(t, db.Where("redemption_id = ?", stored.Id).Find(&received).Error)
				require.Len(t, received, 10)
				total := 0
				for _, claim := range received {
					assert.GreaterOrEqual(t, claim.Amount, 1)
					assert.LessOrEqual(t, claim.Amount, 10)
					assert.Equal(t, claim.Amount*50, claim.Quota, "issued conversion rate stays frozen")
					total += claim.Quota
					var user User
					require.NoError(t, db.First(&user, claim.UserId).Error)
					assert.Equal(t, claim.Quota, user.Quota)
					items, count, statsCount, statsQuota, err := queryRedemptions(BillingHistoryFilter{UserId: user.Id}, 20)
					require.NoError(t, err)
					require.Len(t, items, 1)
					assert.EqualValues(t, 1, count)
					assert.Equal(t, claim.Quota, items[0].Quota)
					assert.True(t, items[0].ExcludedFromStats)
					assert.False(t, items[0].InvoiceEligible)
					assert.Zero(t, statsCount)
					assert.Zero(t, statsQuota)
				}
				assert.Equal(t, packet.Quota, total)
				// Saving a previously loaded editor or toggling an exhausted packet cannot reset it.
				stale.Name = "renamed"
				require.NoError(t, stale.Update())
				stale.Status = common.RedemptionCodeStatusEnabled
				require.NoError(t, stale.SelectUpdate())
				require.NoError(t, db.First(&stored, stored.Id).Error)
				assert.Equal(t, 10, stored.ClaimedCount)
				assert.Equal(t, common.RedemptionCodeStatusUsed, stored.Status)
				require.NoError(t, stored.Delete())
				items, _, _, _, err := queryRedemptions(BillingHistoryFilter{UserId: received[0].UserId}, 20)
				require.NoError(t, err)
				require.Len(t, items, 1, "deleting the issued code must preserve credit history")
				// A high configured cap must not let the first user drain a
				// packet whose per-user average is only two whole units.
				balanced := &Redemption{Name: "balanced", RandomAmount: true, Count: 1, TotalAmount: 50, TotalCount: 25, MaxAmount: 12}
				keys, err = CreateRedemptions(balanced)
				require.NoError(t, err)
				quota, err := Redeem(keys[0], users[0].Id)
				require.NoError(t, err)
				assert.Contains(t, []int{25, 50, 75, 100}, quota)
				var balancedCode Redemption
				require.NoError(t, db.Where(commonKeyCol+" = ?", keys[0]).First(&balancedCode).Error)
				var firstClaim RedemptionBatchClaim
				require.NoError(t, db.Where("user_id = ? AND redemption_id = ?", users[0].Id, balancedCode.Id).First(&firstClaim).Error)
				assert.Contains(t, []int{1, 2, 3, 4}, firstClaim.Amount)

				// Tight caps force the only valid allocation; every integer remains payable.
				tight := &Redemption{Name: "tight", RandomAmount: true, Count: 1, TotalAmount: 10, TotalCount: 2, MaxAmount: 5}
				keys, err = CreateRedemptions(tight)
				require.NoError(t, err)
				for i := range 2 {
					quota, err := Redeem(keys[0], users[i].Id)
					require.NoError(t, err)
					assert.Equal(t, 125, quota)
				}
				// Fractional quota conversion still conserves the packet total.
				operation_setting.USDExchangeRate = 3
				rounded := &Redemption{Name: "rounding", RandomAmount: true, Count: 1, TotalAmount: 5, TotalCount: 5, MaxAmount: 1}
				keys, err = CreateRedemptions(rounded)
				require.NoError(t, err)
				assert.Equal(t, 167, rounded.Quota)
				credited := 0
				for i := range 5 {
					quota, err := Redeem(keys[0], users[i].Id)
					require.NoError(t, err)
					assert.Contains(t, []int{33, 34}, quota)
					credited += quota
				}
				assert.Equal(t, rounded.Quota, credited)

			})
		}
	}
}

func TestRandomRedemptionValidation(t *testing.T) {
	for _, tc := range []struct{ total, count, cap, codes int }{
		{9, 10, 10, 1}, {50, 10, 4, 1}, {50, 0, 10, 1}, {50, 10, 0, 1}, {50, 10, 10, 2},
		{1000000001, 10, 1000000000, 1}, {1000001, 1000001, 1, 1}, {50, 10, -1, 1},
	} {
		request := &Redemption{RandomAmount: true, TotalAmount: tc.total, TotalCount: tc.count, MaxAmount: tc.cap, Count: tc.codes}
		require.Error(t, request.PrepareRandomRedemption())
	}
}

// Enumerate the finite draw space to verify the integer double-mean
// distribution without random sampling or statistical tolerances.
func TestRandomRedemptionAmountDistribution(t *testing.T) {
	for _, tc := range []struct {
		name                         string
		remaining, count, cap, draws int
		weights                      map[int]int
	}{
		{"first claim with a high cap", 50, 25, 12, 4, map[int]int{1: 1, 2: 1, 3: 1, 4: 1}},
		{"fractional average", 11, 4, 12, 5, map[int]int{1: 1, 2: 1, 3: 1, 4: 1, 5: 1}},
		{"near the single claim cap", 23, 2, 12, 2, map[int]int{11: 1, 12: 1}},
		{"near the minimum", 5, 4, 12, 2, map[int]int{1: 1, 2: 1}},
		{"last claim", 9, 1, 12, 1, map[int]int{9: 1}},
		{"depleted packet from screenshot", 10, 10, 12, 1, map[int]int{1: 1}},
		{"tight cap", 10, 2, 5, 1, map[int]int{5: 1}},
		{"cap below double mean", 50, 10, 6, 6, map[int]int{1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1}},
		{"reserve enough to fit remaining caps", 29, 3, 10, 2, map[int]int{9: 1, 10: 1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			weights := make(map[int]int)
			byteCount := (big.NewInt(int64(tc.draws-1)).BitLen() + 7) / 8
			for rank := range tc.draws {
				entropy := big.NewInt(int64(rank)).FillBytes(make([]byte, byteCount))
				amount, err := randomRedemptionAmount(bytes.NewReader(entropy), tc.remaining, tc.count, tc.cap)
				require.NoError(t, err)
				require.Contains(t, tc.weights, amount, "draw must stay within the double-mean range")
				require.GreaterOrEqual(t, amount, 1)
				require.LessOrEqual(t, amount, tc.cap)
				remainder := tc.remaining - amount
				assert.GreaterOrEqual(t, remainder, tc.count-1, "reserve a positive amount per remaining user")
				assert.LessOrEqual(t, remainder, (tc.count-1)*tc.cap, "remaining budget must fit the cap")
				weights[amount]++
			}
			assert.Equal(t, tc.weights, weights)
		})
	}
}

func TestRandomRedemptionAmountRejectsInvalidBalance(t *testing.T) {
	for _, tc := range []struct{ remaining, count, cap int }{
		{0, 1, 12}, {10, 0, 12}, {10, 2, 0}, {9, 10, 12}, {25, 2, 12},
		{1000000001, 1, 1000000000}, {1000001, 1000001, 12}, {10, 2, 1000000001},
	} {
		_, err := randomRedemptionAmount(bytes.NewReader(nil), tc.remaining, tc.count, tc.cap)
		require.Error(t, err)
	}
	_, err := randomRedemptionAmount(bytes.NewReader(nil), 50, 25, 12)
	require.ErrorIs(t, err, io.EOF, "entropy failure must not issue an amount")
}

func TestRandomRedemptionAmountLargeBudget(t *testing.T) {
	for _, tc := range []struct {
		name                        string
		rank                        int64
		remaining, count, cap, want int
		bytes                       int
	}{
		{"largest budget, first draw", 0, 1000000000, 1000000, 1000000000, 1, 2},
		{"largest budget, last draw", 1999, 1000000000, 1000000, 1000000000, 2000, 2},
		{"one remaining user", 0, 1000000000, 1, 1000000000, 1000000000, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			entropy := big.NewInt(tc.rank).FillBytes(make([]byte, tc.bytes))
			amount, err := randomRedemptionAmount(bytes.NewReader(entropy), tc.remaining, tc.count, tc.cap)
			require.NoError(t, err)
			assert.Equal(t, tc.want, amount)
		})
	}
}
