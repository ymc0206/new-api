package model

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/internal/testdb"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestBatchUpdateRetryDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			dsn := "local"
			if dialect == "sqlite" {
				oldPath := common.SQLitePath
				common.SQLitePath = filepath.Join(t.TempDir(), "accounting.db") + "?_pragma=busy_timeout(50)"
				t.Cleanup(func() { common.SQLitePath = oldPath })
			} else {
				dsn = testdb.IsolatedDSN(t, dialect)
			}
			t.Setenv("SQL_DSN", dsn)
			t.Setenv("LOG_SQL_DSN", "")
			db, dbType, err := chooseDB("SQL_DSN", false)
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(1)
			oldDB, oldType, oldLogType := DB, common.MainDatabaseType(), common.LogDatabaseType()
			DB = db
			common.SetMainDatabaseType(dbType)
			initCol()
			t.Cleanup(func() {
				DB = oldDB
				common.SetDatabaseTypes(oldType, oldLogType)
				initCol()
				require.NoError(t, sqlDB.Close())
			})
			tables := []any{&User{}, &Token{}, &Channel{}, &Option{}}
			for _, table := range tables {
				require.False(t, db.Migrator().HasTable(table), "accounting tests require an empty test database")
			}
			t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(tables...)) })
			require.NoError(t, db.AutoMigrate(&User{}, &Token{}, &Channel{}, &Option{}))
			resetBatchUpdateTestState(t)
			var version string
			query := "SELECT version()"
			if dialect == "sqlite" {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Logf("database version: %s", version)
			require.NoError(t, batchUpdate())

			for _, table := range []string{"tokens", "channels", "users"} {
				t.Run("rollback_"+table, func(t *testing.T) {
					user, token, channel := createAccountingBatchTestFixture(t)
					queueAccountingCharge(t, user, token, channel)
					injected := errors.New("injected SQL failure")
					added := false
					const callback = "test:batch_sql_failure"
					require.NoError(t, db.Callback().Update().Before("gorm:update").Register(callback, func(tx *gorm.DB) {
						if tx.Statement.Table != table {
							return
						}
						if !added {
							added = true
							// New work must not be mixed with or erased by the old batch.
							addNewRecord(BatchUpdateTypeUserQuota, user.Id, 25)
							addNewRecord(BatchUpdateTypeTokenQuota, token.Id, 25)
							addNewRecord(BatchUpdateTypeUsedQuota, user.Id, -25)
							addNewRecord(BatchUpdateTypeChannelUsedQuota, channel.Id, -25)
						}
						tx.AddError(injected)
					}))
					require.ErrorIs(t, batchUpdate(), injected)
					require.ErrorIs(t, batchUpdate(), injected)
					require.True(t, added)
					balance, err := GetSettledUserQuota(user.Id)
					require.NoError(t, err)
					assert.Equal(t, 925, balance)
					canceled, cancel := context.WithCancel(context.Background())
					cancel()
					require.ErrorIs(t, errors.Join(flushBatch(canceled)), context.Canceled)
					var got User
					var gotToken Token
					var gotChannel Channel
					require.NoError(t, db.First(&got, user.Id).Error)
					require.NoError(t, db.First(&gotToken, token.Id).Error)
					require.NoError(t, db.First(&gotChannel, channel.Id).Error)
					// Only the rejected row may remain outstanding. The second
					// flush has applied the new adjustment to every other row.
					if table == "users" {
						assert.Equal(t, user.Quota, got.Quota)
						assert.Equal(t, user.UsedQuota, got.UsedQuota)
						assert.Equal(t, user.RequestCount, got.RequestCount)
					} else {
						assert.Equal(t, user.Quota-75, got.Quota)
						assert.Equal(t, user.UsedQuota+75, got.UsedQuota)
						assert.Equal(t, user.RequestCount+1, got.RequestCount)
					}
					if table == "tokens" {
						assert.Equal(t, token.RemainQuota, gotToken.RemainQuota)
						assert.Equal(t, token.UsedQuota, gotToken.UsedQuota)
					} else {
						assert.Equal(t, token.RemainQuota-75, gotToken.RemainQuota)
						assert.Equal(t, token.UsedQuota+75, gotToken.UsedQuota)
					}
					if table == "channels" {
						assert.Equal(t, channel.UsedQuota, gotChannel.UsedQuota)
					} else {
						assert.Equal(t, channel.UsedQuota+75, gotChannel.UsedQuota)
					}
					require.NoError(t, db.Callback().Update().Remove(callback))
					require.NoError(t, batchUpdate())
					require.NoError(t, batchUpdate()) // no replay
					require.NoError(t, db.First(&got, user.Id).Error)
					require.NoError(t, db.First(&gotToken, token.Id).Error)
					require.NoError(t, db.First(&gotChannel, channel.Id).Error)
					assert.Equal(t, user.Quota-75, got.Quota)
					assert.Equal(t, user.UsedQuota+75, got.UsedQuota)
					assert.Equal(t, user.RequestCount+1, got.RequestCount)
					assert.Equal(t, token.RemainQuota-75, gotToken.RemainQuota)
					assert.Equal(t, token.UsedQuota+75, gotToken.UsedQuota)
					assert.Equal(t, channel.UsedQuota+75, gotChannel.UsedQuota)
				})
			}

			t.Run("wallet_read_across_handoff", func(t *testing.T) {
				user, _, _ := createAccountingBatchTestFixture(t)
				require.NoError(t, DecreaseUserQuota(user.Id, 75, false))
				// The wallet SELECT has finished but the reminder has not yet
				// sampled the queue. Move and commit the entire batch in between.
				const callback = "test:wallet_read_across_handoff"
				committed := false
				require.NoError(t, db.Callback().Query().After("gorm:query").Register(callback, func(tx *gorm.DB) {
					if tx.Statement.Table == "users" && !committed {
						committed = true
						tx.AddError(batchUpdate())
					}
				}))
				t.Cleanup(func() { _ = db.Callback().Query().Remove(callback) })
				balance, err := GetSettledUserQuota(user.Id)
				require.NoError(t, err)
				require.True(t, committed)
				assert.Equal(t, 925, balance)
			})

			t.Run("commit_response_lost", func(t *testing.T) {
				user, token, channel := createAccountingBatchTestFixture(t)
				originalPool, originalStatementPool := db.ConnPool, db.Statement.ConnPool
				pool := &batchCommitPool{ConnPool: sqlDB, nextCommit: func(tx *sql.Tx) error {
					if err := tx.Commit(); err != nil {
						return err
					}
					return errors.New("COMMIT succeeded but its response was lost")
				}}
				db.ConnPool, db.Statement.ConnPool = pool, pool
				defer func() { db.ConnPool, db.Statement.ConnPool = originalPool, originalStatementPool }()
				queueAccountingCharge(t, user, token, channel)
				require.ErrorIs(t, batchUpdate(), ErrSettlementCommitUnknown)
				balance, err := GetSettledUserQuota(user.Id)
				require.NoError(t, err)
				assert.Equal(t, 900, balance, "a committed batch with a lost response must not count twice")
				assert.Equal(t, 900, getUserQuotaFromDB(t, user.Id))
				assert.Equal(t, 900, getTokenFromDB(t, token.Id).RemainQuota)
				require.NoError(t, batchUpdate())
				require.NoError(t, batchUpdate())
				var got User
				var gotChannel Channel
				require.NoError(t, db.First(&got, user.Id).Error)
				require.NoError(t, db.First(&gotChannel, channel.Id).Error)
				assert.Equal(t, 900, got.Quota)
				assert.Equal(t, 100, got.UsedQuota)
				assert.Equal(t, 1, got.RequestCount)
				gotToken := getTokenFromDB(t, token.Id)
				assert.Equal(t, 900, gotToken.RemainQuota)
				assert.Equal(t, 100, gotToken.UsedQuota)
				assert.EqualValues(t, 100, gotChannel.UsedQuota)
			})
			t.Run("commit_still_running", func(t *testing.T) {
				user, _, _ := createAccountingBatchTestFixture(t)
				originalPool, originalStatementPool := db.ConnPool, db.Statement.ConnPool
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				pool := &batchCommitPool{ConnPool: sqlDB, nextCommit: func(tx *sql.Tx) error {
					// Shutdown interrupts the periodic writer after SQL, while
					// a later adjustment arrives. Neither delta may be replayed.
					cancel()
					addNewRecord(BatchUpdateTypeUserQuota, user.Id, 5)
					_, err := GetSettledUserQuota(user.Id)
					assert.ErrorIs(t, err, ErrQuotaReminderBusy)
					return tx.Commit()
				}}
				db.ConnPool, db.Statement.ConnPool = pool, pool
				defer func() { db.ConnPool, db.Statement.ConnPool = originalPool, originalStatementPool }()
				addNewRecord(BatchUpdateTypeUserQuota, user.Id, -10)
				require.NoError(t, errors.Join(flushBatch(ctx)))
				require.ErrorIs(t, ctx.Err(), context.Canceled)
				require.ErrorIs(t, drainBatch(ctx), context.Canceled)
				balance, err := GetSettledUserQuota(user.Id)
				require.NoError(t, err)
				assert.Equal(t, 995, balance)
				require.NoError(t, drainBatch(t.Context()))
				assert.Equal(t, 995, getUserQuotaFromDB(t, user.Id))
			})
			t.Run("independent_concurrent_writers", func(t *testing.T) {
				user, token, channel := createAccountingBatchTestFixture(t)
				sqlDB.SetMaxOpenConns(4)
				defer sqlDB.SetMaxOpenConns(1)
				other := createReserveTestUser(t, 1000)
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				start := make(chan struct{})
				done := make(chan error, 2)
				for range 2 {
					go func() {
						<-start
						var err error
						// SQLite can reject a concurrent write before commit.
						for range 3 {
							err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
								if err := increaseTokenQuota(tx, token.Id, -10); err != nil {
									return err
								}
								if err := updateChannelUsedQuota(tx, channel.Id, 10); err != nil {
									return err
								}
								for _, id := range []int{user.Id, other.Id} {
									if err := updateUserQuotaUsedQuotaAndRequestCount(tx, id, -10, 10, 1); err != nil {
										return err
									}
								}
								return nil
							})
							if err == nil {
								break
							}
						}
						done <- err
					}()
				}
				close(start)
				require.NoError(t, <-done)
				require.NoError(t, <-done)
				assert.Equal(t, 980, getUserQuotaFromDB(t, user.Id))
				assert.Equal(t, 980, getUserQuotaFromDB(t, other.Id))
				assert.Equal(t, 980, getTokenFromDB(t, token.Id).RemainQuota)
				var gotChannel Channel
				require.NoError(t, db.First(&gotChannel, channel.Id).Error)
				assert.EqualValues(t, 20, gotChannel.UsedQuota)
			})
			t.Run("shutdown_drains_pending_and_new_work", func(t *testing.T) {
				user, token, channel := createAccountingBatchTestFixture(t)
				injected := errors.New("pending shutdown batch")
				const callback = "test:shutdown_batch"
				// Fail both the periodic write and the first shutdown attempt.
				failures := 2
				require.NoError(t, db.Callback().Update().Before("gorm:update").Register(callback, func(tx *gorm.DB) {
					if tx.Statement.Table == "users" && failures > 0 {
						failures--
						tx.AddError(injected)
					}
				}))
				t.Cleanup(func() { _ = db.Callback().Update().Remove(callback) })
				queueAccountingCharge(t, user, token, channel)
				require.ErrorIs(t, batchUpdate(), injected)
				// A refund queued after the failed tick must be drained too.
				addNewRecord(BatchUpdateTypeUserQuota, user.Id, 100)
				addNewRecord(BatchUpdateTypeTokenQuota, token.Id, 100)
				addNewRecord(BatchUpdateTypeUsedQuota, user.Id, -100)
				addNewRecord(BatchUpdateTypeChannelUsedQuota, channel.Id, -100)
				canceled, cancel := context.WithCancel(context.Background())
				cancel()
				require.ErrorIs(t, drainBatch(canceled), context.Canceled)
				ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
				defer stop()
				require.NoError(t, drainBatch(ctx))
				require.NoError(t, drainBatch(ctx)) // No replay on a second drain.
				var got User
				var gotChannel Channel
				require.NoError(t, db.First(&got, user.Id).Error)
				require.NoError(t, db.First(&gotChannel, channel.Id).Error)
				assert.Equal(t, 1000, got.Quota)
				assert.Zero(t, got.UsedQuota)
				assert.Equal(t, 1, got.RequestCount)
				gotToken := getTokenFromDB(t, token.Id)
				assert.Equal(t, 1000, gotToken.RemainQuota)
				assert.Zero(t, gotToken.UsedQuota)
				assert.Zero(t, gotChannel.UsedQuota)
			})
			t.Run("shutdown_cancels_sleeping_writer", func(t *testing.T) {
				resetBatchUpdateTestState(t)
				oldInterval := common.BatchUpdateInterval
				common.BatchUpdateInterval = 3600
				defer func() { common.BatchUpdateInterval = oldInterval }()
				ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
				defer cancel()
				stop := InitBatchUpdater()
				require.NoError(t, stop(ctx))
			})
			t.Run("shutdown_cancels_inflight_writer_and_retries", func(t *testing.T) {
				user, _, _ := createAccountingBatchTestFixture(t)
				before := getUserQuotaFromDB(t, user.Id)
				oldInterval := common.BatchUpdateInterval
				common.BatchUpdateInterval = 0 // Invalid intervals must still support cancellation.
				defer func() { common.BatchUpdateInterval = oldInterval }()
				entered := make(chan struct{})
				var once sync.Once
				const callback = "test:cancel_periodic_sql"
				require.NoError(t, db.Callback().Update().Before("gorm:update").Register(callback, func(tx *gorm.DB) {
					if tx.Statement.Table == "users" {
						once.Do(func() {
							close(entered)
							<-tx.Statement.Context.Done()
							tx.AddError(tx.Statement.Context.Err())
						})
					}
				}))
				t.Cleanup(func() { _ = db.Callback().Update().Remove(callback) })
				addNewRecord(BatchUpdateTypeUserQuota, user.Id, -10)
				stop := InitBatchUpdater()
				ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
				defer cancel()
				select {
				case <-entered:
				case <-ctx.Done():
					_ = stop(ctx)
					t.Fatal("periodic writer did not enter SQL")
				}
				addNewRecord(BatchUpdateTypeUserQuota, user.Id, 5)
				require.NoError(t, stop(ctx))
				assert.Equal(t, before-5, getUserQuotaFromDB(t, user.Id))
			})
			t.Run("nonbatch_and_deleted_objects", func(t *testing.T) {
				user, token, channel := createAccountingBatchTestFixture(t)
				common.BatchUpdateEnabled = false
				require.NoError(t, IncreaseTokenQuota(token.Id, token.Key, 25))
				require.NoError(t, DecreaseTokenQuota(token.Id, token.Key, 10))
				UpdateChannelUsedQuota(channel.Id, -25)
				assert.Equal(t, 1015, getTokenFromDB(t, token.Id).RemainQuota)
				var gotChannel Channel
				require.NoError(t, db.First(&gotChannel, channel.Id).Error)
				assert.EqualValues(t, -25, gotChannel.UsedQuota)
				hardDeleted := createReserveTestToken(t, 1000)
				common.BatchUpdateEnabled = true
				require.NoError(t, SettleWalletQuota(user.Id, 50, &SettlementToken{ID: token.Id, Key: token.Key}))
				require.NoError(t, DecreaseTokenQuota(hardDeleted.Id, hardDeleted.Key, 50))
				UpdateChannelUsedQuota(channel.Id, 50)
				require.NoError(t, db.Delete(&token).Error)
				require.NoError(t, db.Unscoped().Delete(&hardDeleted).Error)
				require.NoError(t, db.Delete(&channel).Error)
				require.NoError(t, batchUpdate())
				assert.Equal(t, 950, getUserQuotaFromDB(t, user.Id))
				var deleted Token
				require.NoError(t, db.Unscoped().First(&deleted, token.Id).Error)
				assert.True(t, deleted.DeletedAt.Valid)
				assert.Equal(t, 965, deleted.RemainQuota)
				assert.Equal(t, 35, deleted.UsedQuota)
				assert.ErrorIs(t, db.Unscoped().First(&Token{}, hardDeleted.Id).Error, gorm.ErrRecordNotFound)
				assert.ErrorIs(t, db.First(&gotChannel, channel.Id).Error, gorm.ErrRecordNotFound)

				require.NoError(t, IncreaseTokenQuota(token.Id, token.Key, 50))
				require.NoError(t, batchUpdate())
				common.BatchUpdateEnabled = false
				require.NoError(t, IncreaseTokenQuota(token.Id, token.Key, 10)) // Direct updates stay scoped.
				require.NoError(t, db.Unscoped().First(&deleted, token.Id).Error)
				assert.True(t, deleted.DeletedAt.Valid)
				assert.Equal(t, 1015, deleted.RemainQuota)
				assert.Equal(t, -15, deleted.UsedQuota)
			})
		})
	}
}

func queueAccountingCharge(t *testing.T, user User, token Token, channel Channel) {
	t.Helper()
	require.NoError(t, SettleWalletQuota(user.Id, 100, &SettlementToken{ID: token.Id, Key: token.Key}))
	UpdateUserUsedQuotaAndRequestCount(user.Id, 100)
	UpdateChannelUsedQuota(channel.Id, 100)
}

func createAccountingBatchTestFixture(t *testing.T) (User, Token, Channel) {
	t.Helper()
	resetBatchUpdateTestState(t)
	common.BatchUpdateEnabled = true
	user := createReserveTestUser(t, 1000)
	token := Token{UserId: user.Id, Key: "batch-token-" + common.GetRandomString(8), Name: "batch retry", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 1000}
	channel := Channel{Name: "batch retry", Key: "unused"}
	require.NoError(t, DB.Create(&token).Error)
	require.NoError(t, DB.Create(&channel).Error)
	return user, token, channel
}
