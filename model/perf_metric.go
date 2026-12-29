package model

import (
	"context"
	"fmt"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// PerfMetric stores aggregated relay performance metrics for the model square.
type PerfMetric struct {
	Id                    int    `json:"id" gorm:"primaryKey"`
	ModelName             string `json:"model_name" gorm:"size:128;uniqueIndex:idx_perf_model_group_bucket,priority:1"`
	Group                 string `json:"group" gorm:"column:group;size:64;uniqueIndex:idx_perf_model_group_bucket,priority:2"`
	BucketTs              int64  `json:"bucket_ts" gorm:"uniqueIndex:idx_perf_model_group_bucket,priority:3;index:idx_perf_bucket_ts"`
	RequestCount          int64  `json:"-" gorm:"default:0"`
	SuccessCount          int64  `json:"-" gorm:"default:0"`
	TotalLatencyMs        int64  `json:"-" gorm:"default:0"`
	TtftSumMs             int64  `json:"-" gorm:"default:0"`
	TtftCount             int64  `json:"-" gorm:"default:0"`
	OutputTokens          int64  `json:"-" gorm:"default:0"`
	GenerationMs          int64  `json:"-" gorm:"default:0"`
	CacheRequests         int64  `json:"-" gorm:"default:0"`
	CacheHits             int64  `json:"-" gorm:"default:0"`
	CachedTokens          int64  `json:"-" gorm:"default:0"`
	CacheTokenReadTokens  int64  `json:"-" gorm:"default:0"`
	CacheTokenDenominator int64  `json:"-" gorm:"default:0"`
}

func (PerfMetric) TableName() string {
	return "perf_metrics"
}

type mysqlPerfMetric struct {
	PerfMetric
	GroupIdentity []byte `gorm:"column:group_identity"`
}

func migrateMySQLPerfMetricGroups(db *gorm.DB) error {
	if db.Migrator().HasColumn(&PerfMetric{}, "group_identity") {
		return nil
	}
	// Old buckets keep the empty identity. Install the new column and
	// replace the unique index in one DDL statement before writers use it.
	err := db.Exec("ALTER TABLE perf_metrics ADD COLUMN group_identity VARBINARY(257) NOT NULL DEFAULT '', " +
		"DROP INDEX idx_perf_model_group_bucket, " +
		"ADD UNIQUE INDEX idx_perf_model_group_bucket (model_name, `group`, bucket_ts, group_identity)").Error
	if err != nil {
		return fmt.Errorf("migrate MySQL performance metric group identities: %w", err)
	}
	return nil
}

func UpsertPerfMetric(metric *PerfMetric) error {
	if metric == nil || metric.RequestCount == 0 {
		return nil
	}
	var row any = metric
	if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
		// The leading byte distinguishes new samples even for an empty group.
		row = &mysqlPerfMetric{PerfMetric: *metric, GroupIdentity: []byte(":" + metric.Group)}
	}
	return DB.Clauses(clause.OnConflict{
		Columns: []clause.Column{
			{Name: "model_name"},
			{Name: "group"},
			{Name: "bucket_ts"},
		},
		DoUpdates: clause.Assignments(map[string]any{
			"request_count":           gorm.Expr("perf_metrics.request_count + ?", metric.RequestCount),
			"success_count":           gorm.Expr("perf_metrics.success_count + ?", metric.SuccessCount),
			"total_latency_ms":        gorm.Expr("perf_metrics.total_latency_ms + ?", metric.TotalLatencyMs),
			"ttft_sum_ms":             gorm.Expr("perf_metrics.ttft_sum_ms + ?", metric.TtftSumMs),
			"ttft_count":              gorm.Expr("perf_metrics.ttft_count + ?", metric.TtftCount),
			"output_tokens":           gorm.Expr("perf_metrics.output_tokens + ?", metric.OutputTokens),
			"generation_ms":           gorm.Expr("perf_metrics.generation_ms + ?", metric.GenerationMs),
			"cache_requests":          gorm.Expr("perf_metrics.cache_requests + ?", metric.CacheRequests),
			"cache_hits":              gorm.Expr("perf_metrics.cache_hits + ?", metric.CacheHits),
			"cached_tokens":           gorm.Expr("perf_metrics.cached_tokens + ?", metric.CachedTokens),
			"cache_token_read_tokens": gorm.Expr("perf_metrics.cache_token_read_tokens + ?", metric.CacheTokenReadTokens),
			"cache_token_denominator": gorm.Expr("perf_metrics.cache_token_denominator + ?", metric.CacheTokenDenominator),
		}),
	}).Create(row).Error
}

type PerfMetricCacheBucket struct {
	SuccessCount          int64
	TtftSumMs             int64
	TtftCount             int64
	Group                 string `json:"group" gorm:"column:group_name"`
	BucketTs              int64  `json:"bucket_ts"`
	RequestCount          int64  `json:"request_count"`
	OutputTokens          int64  `json:"output_tokens"`
	GenerationMs          int64  `json:"generation_ms"`
	CacheRequests         int64  `json:"cache_requests"`
	CacheTokenRequests    int64  `json:"-"`
	CacheHits             int64  `json:"cache_hits"`
	CachedTokens          int64  `json:"cached_tokens"`
	CacheTokenReadTokens  int64  `json:"cache_token_read_tokens"`
	CacheTokenDenominator int64  `json:"cache_token_denominator"`
}

func GetPerfMetricCacheBucketsAll(startTs int64, endTs int64, groups []string, includeLegacy bool) ([]PerfMetricCacheBucket, error) {
	var buckets []PerfMetricCacheBucket
	groupColumn := perfMetricExactGroupColumn()
	query := DB.Model(&PerfMetric{}).
		Select(groupColumn+" as group_name, bucket_ts, SUM(success_count) as success_count, SUM(ttft_sum_ms) as ttft_sum_ms, SUM(ttft_count) as ttft_count, SUM(request_count) as request_count, SUM(output_tokens) as output_tokens, SUM(generation_ms) as generation_ms, SUM(cache_requests) as cache_requests, SUM(CASE WHEN cache_token_denominator > 0 THEN cache_requests ELSE 0 END) as cache_token_requests, SUM(cache_hits) as cache_hits, SUM(cached_tokens) as cached_tokens, SUM(cache_token_read_tokens) as cache_token_read_tokens, SUM(cache_token_denominator) as cache_token_denominator").
		Where("bucket_ts >= ? AND bucket_ts <= ?", startTs, endTs)
	query = scopePerfMetricGroups(query, groups, includeLegacy)
	err := query.
		Group(groupColumn + ", bucket_ts").
		Having("SUM(request_count) > 0").
		Order("bucket_ts ASC").
		Find(&buckets).Error
	return buckets, err
}

func GetPerfMetrics(modelName string, group string, startTs int64, endTs int64, allowedGroups []string) ([]PerfMetric, error) {
	var metrics []PerfMetric
	query := DB.Model(&PerfMetric{}).
		Where("model_name = ? AND bucket_ts >= ? AND bucket_ts <= ?", modelName, startTs, endTs)
	if group != "" {
		query = query.Where(perfMetricExactGroupColumn()+" = ?", group)
	}
	query = scopePerfMetricGroups(query, allowedGroups, allowedGroups == nil)
	err := query.Order("bucket_ts ASC").Find(&metrics).Error
	return metrics, err
}

// GroupHealthTotals is restricted to counters needed for availability, latency
// and the cache read share. An empty group allowlist never means all groups.
type GroupHealthTotals struct {
	GroupName   string
	Requests    int64
	Successes   int64
	LatencyMs   int64
	CacheReads  int64
	CacheInputs int64
}

func GetGroupHealthTotals(ctx context.Context, groups []string, modelName string, start, end int64) ([]GroupHealthTotals, error) {
	if len(groups) == 0 {
		return nil, nil
	}
	group := perfMetricExactGroupColumn()
	query := DB.WithContext(ctx).Model(&PerfMetric{}).
		Select(group+" AS group_name, SUM(request_count) AS requests, SUM(success_count) AS successes, SUM(total_latency_ms) AS latency_ms, SUM(cache_token_read_tokens) AS cache_reads, SUM(cache_token_denominator) AS cache_inputs").
		Where("bucket_ts >= ? AND bucket_ts <= ?", start, end)
	query = scopePerfMetricGroups(query, groups, false)
	if modelName != "" {
		if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
			query = query.Where("CAST(model_name AS BINARY) = ?", modelName)
		} else {
			query = query.Where("model_name = ?", modelName)
		}
	}
	var rows []GroupHealthTotals
	err := query.Group(group).Find(&rows).Error
	return rows, err
}

// GetModelHealthMetrics returns the minimum hourly fields for an exact group
// and explicit page of model names. Never expand an empty selection.
func GetModelHealthMetrics(ctx context.Context, group string, names []string, start, end int64) ([]PerfMetric, error) {
	if group == "" || len(names) == 0 {
		return nil, nil
	}
	query := DB.WithContext(ctx).Model(&PerfMetric{}).
		Select("group", "model_name", "request_count", "success_count", "total_latency_ms", "cache_token_read_tokens", "cache_token_denominator").
		Where("bucket_ts >= ? AND bucket_ts <= ? AND model_name IN ?", start, end, names)
	var rows []PerfMetric
	err := scopePerfMetricGroups(query, []string{group}, false).Find(&rows).Error
	return rows, err
}

func perfMetricExactGroupColumn() string {
	// Match the case-sensitive group permission check used for in-memory metrics.
	if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
		return "CAST(CONVERT(" + commonGroupCol + " USING utf8mb4) AS BINARY)"
	}
	return commonGroupCol
}

func scopePerfMetricGroups(query *gorm.DB, groups []string, includeLegacy bool) *gorm.DB {
	if common.UsingMainDatabase(common.DatabaseTypeMySQL) && !includeLegacy {
		if groups == nil {
			return query.Where("group_identity <> ''")
		}
		identities := make([][]byte, 0, len(groups))
		for _, group := range groups {
			identities = append(identities, []byte(":"+group))
		}
		return query.Where("group_identity IN ?", identities)
	}
	if groups != nil {
		query = query.Where(perfMetricExactGroupColumn()+" IN ?", groups)
	}
	return query
}

type PerfMetricSummary struct {
	ModelName      string `json:"model_name"`
	RequestCount   int64  `json:"request_count"`
	SuccessCount   int64  `json:"success_count"`
	TotalLatencyMs int64  `json:"total_latency_ms"`
	OutputTokens   int64  `json:"output_tokens"`
	GenerationMs   int64  `json:"generation_ms"`
}

type PerfMetricSummaryBucket struct {
	ModelName      string `json:"model_name"`
	BucketTs       int64  `json:"bucket_ts"`
	RequestCount   int64  `json:"request_count"`
	SuccessCount   int64  `json:"success_count"`
	TotalLatencyMs int64  `json:"total_latency_ms"`
	OutputTokens   int64  `json:"output_tokens"`
	GenerationMs   int64  `json:"generation_ms"`
}

func GetPerfMetricsSummaryBucketsAll(startTs int64, endTs int64, groups []string, includeLegacy bool) ([]PerfMetricSummaryBucket, error) {
	var summaries []PerfMetricSummaryBucket
	query := DB.Model(&PerfMetric{}).
		Select("model_name, bucket_ts, SUM(request_count) as request_count, SUM(success_count) as success_count, SUM(total_latency_ms) as total_latency_ms, SUM(output_tokens) as output_tokens, SUM(generation_ms) as generation_ms").
		Where("bucket_ts >= ? AND bucket_ts <= ?", startTs, endTs)
	query = scopePerfMetricGroups(query, groups, includeLegacy)
	err := query.
		Group("model_name, bucket_ts").
		Having("SUM(request_count) > 0").
		Order("bucket_ts ASC").
		Find(&summaries).Error
	return summaries, err
}

// GetRecentPerfMetricSuccessBuckets reads the latest nonempty hours within
// the supplied history window, independently of the summary's reporting window.
func GetRecentPerfMetricSuccessBuckets(modelName string, startTs int64, endTs int64, groups []string, includeLegacy bool, limit int) ([]PerfMetricSummaryBucket, error) {
	if modelName == "" || limit <= 0 || (groups != nil && len(groups) == 0) {
		return nil, nil
	}
	const hourBucket = "bucket_ts - (bucket_ts % 3600)"
	query := DB.Model(&PerfMetric{}).
		Select("model_name, "+hourBucket+" AS bucket_ts, SUM(request_count) AS request_count, SUM(success_count) AS success_count").
		Where("model_name = ? AND bucket_ts >= ? AND bucket_ts <= ? AND request_count > 0", modelName, startTs, endTs)
	query = scopePerfMetricGroups(query, groups, includeLegacy)
	var buckets []PerfMetricSummaryBucket
	err := query.Group("model_name, " + hourBucket).
		Order("bucket_ts DESC").Limit(limit).Find(&buckets).Error
	return buckets, err
}

func DeletePerfMetricsBefore(cutoffTs int64) error {
	if cutoffTs <= 0 {
		return nil
	}
	return DB.Where("bucket_ts < ?", cutoffTs).Delete(&PerfMetric{}).Error
}
