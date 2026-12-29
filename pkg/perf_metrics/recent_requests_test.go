package perfmetrics

import (
	"strconv"
	"testing"

	"github.com/QuantumNous/new-api/model"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRecentRequestStatusUsesFinalResultsAndSeparateWindows(t *testing.T) {
	const now int64 = 10000
	acc := newRequestStatusAccumulator(now)
	for _, row := range []model.RelayRequestSample{
		{CreatedAt: now, RequestId: "same", Type: model.LogTypeConsume, UseTime: 2, Group: "a"},
		{CreatedAt: now - 1, RequestId: "same", Type: model.LogTypeError, UseTime: 10, Group: "b"},
		{CreatedAt: now - 300, RequestId: "failure", Type: model.LogTypeError, UseTime: 4, Group: "a"},
		{CreatedAt: now - 1800, RequestId: "older", Type: model.LogTypeConsume, UseTime: 6, Group: "a"},
	} {
		acc.add(row)
	}
	stats := acc.stats
	assert.Equal(t, RequestWindowStats{RequestCount: 2, SuccessCount: 1, FailureCount: 1, SuccessRate: 50, AvgLatencyMs: 3000, LastRequestAt: now, HasData: true}, stats.FiveMinutes)
	assert.EqualValues(t, 3, stats.ThirtyMinutes.RequestCount)
	assert.InDelta(t, 200.0/3, stats.ThirtyMinutes.SuccessRate, 0.0001)
	assert.EqualValues(t, 4000, stats.ThirtyMinutes.AvgLatencyMs)
	assert.NotContains(t, stats.ByGroup, "b")
	require.Len(t, stats.ByGroup["a"].Samples, 3)
	assert.Equal(t, RequestSample{Time: now, LatencyMs: 2000, Success: true}, stats.ByGroup["a"].Samples[0])
}

func TestModelAvailabilityIsScopedToGroupAndFinalOutcome(t *testing.T) {
	acc := newRequestStatusAccumulator(10000)
	for _, row := range []model.RelayRequestSample{
		{RequestId: "one", Group: "a", ModelName: "v1", Type: model.LogTypeConsume, CreatedAt: 10000},
		{RequestId: "one", Group: "a", ModelName: "v1", Type: model.LogTypeError, CreatedAt: 9999},
		{RequestId: "two", Group: "a", ModelName: "v2", Type: model.LogTypeConsume, UseTime: 11, CreatedAt: 9999},
		{RequestId: "three", Group: "b", ModelName: "v1", Type: model.LogTypeError, CreatedAt: 9998},
		{RequestId: "four", Group: "a", ModelName: "v1", Type: model.LogTypeError, CreatedAt: 9930},
	} {
		acc.add(row)
	}
	group := acc.stats.ByGroup["a"]
	assert.Equal(t, AvailabilitySummary{HasData: true, SuccessRate: 50, Minutes: [30]uint8{28: MinuteFailed, 29: MinuteSuccess}}, group.ModelAvailability("v1"))
	assert.Equal(t, AvailabilitySummary{HasData: true, SuccessRate: 100, Minutes: [30]uint8{29: MinuteSlow}}, group.ModelAvailability("v2"))
	assert.Equal(t, AvailabilitySummary{}, group.ModelAvailability("V1"))
}

func TestAvailabilityMinutesPreserveWorstOutcomeBeyondSampleLimit(t *testing.T) {
	const now int64 = 10000
	acc := newRequestStatusAccumulator(now)
	for i := range 288 {
		acc.add(model.RelayRequestSample{CreatedAt: now, RequestId: strconv.Itoa(i), Type: model.LogTypeConsume})
	}
	acc.add(model.RelayRequestSample{CreatedAt: now - 30, RequestId: "fail", Type: model.LogTypeError})
	acc.add(model.RelayRequestSample{CreatedAt: now - 40, RequestId: "slow", Type: model.LogTypeConsume, UseTime: 10})
	acc.add(model.RelayRequestSample{CreatedAt: now - 60, RequestId: "slow2", Type: model.LogTypeConsume, UseTime: 10})
	acc.add(model.RelayRequestSample{CreatedAt: now - 1800, RequestId: "first", Type: model.LogTypeConsume, UseTime: 9})
	var minutes [30]uint8
	minutes[0], minutes[28], minutes[29] = MinuteSuccess, MinuteSlow, MinuteFailed
	expected := AvailabilitySummary{HasData: true, SuccessRate: 99.7, Minutes: minutes}
	assert.Equal(t, expected, acc.stats.ByGroup["default"].AvailabilitySummary())
	assert.Equal(t, expected, acc.stats.AvailabilitySummary())
}

func TestRecentRequestStatusFirstTokenWindows(t *testing.T) {
	const now int64 = 10000
	rows := []model.RelayRequestSample{
		{CreatedAt: now, RequestId: "retry", Type: model.LogTypeConsume, Group: "b", TTFTMs: 8000},
		{CreatedAt: now - 1, RequestId: "retry", Type: model.LogTypeConsume, Group: "a", TTFTMs: 9000},
		{CreatedAt: now - 2, RequestId: "failure", Type: model.LogTypeError, Group: "a", TTFTMs: 5000},
		{CreatedAt: now - 3, RequestId: "no-timing", Type: model.LogTypeConsume, Group: "a"},
	}
	for i := int64(20); i > 10; i-- {
		rows = append(rows, model.RelayRequestSample{
			CreatedAt: now - (21-i)*180, RequestId: strconv.FormatInt(i, 10),
			Type: model.LogTypeConsume, Group: "a", TTFTMs: i * 100,
		})
	}
	acc := newRequestStatusAccumulator(now)
	for _, row := range rows {
		acc.add(row)
	}
	stats := acc.stats
	a := stats.ByGroup["a"]
	assert.EqualValues(t, 1, a.FiveMinutes.TTFTCount)
	assert.EqualValues(t, 2000, a.FiveMinutes.AvgTTFTMs)
	assert.EqualValues(t, 10, a.ThirtyMinutes.TTFTCount)
	assert.EqualValues(t, 1550, a.ThirtyMinutes.AvgTTFTMs)
	assert.EqualValues(t, 8000, stats.ByGroup["b"].ThirtyMinutes.AvgTTFTMs)
	assert.EqualValues(t, 11, stats.ThirtyMinutes.TTFTCount)
}

func TestBuildRequestWindowStats(t *testing.T) {
	assert.Equal(
		t,
		RequestWindowStats{RequestCount: 6, SuccessCount: 5, FailureCount: 1, SuccessRate: 83.33, AvgLatencyMs: 1500, LastRequestAt: 42, HasData: true},
		buildRequestWindowStats(6, 5, 1.5, 42),
	)
	assert.Equal(t, RequestWindowStats{}, buildRequestWindowStats(0, 0, 0, 0))
}

func TestRecentSuccessSeriesAggregatesHoursByRequestCount(t *testing.T) {
	assert.Equal(t, []SuccessRatePoint{
		{Ts: 3600, SuccessRate: 75},
		{Ts: 10800, SuccessRate: 33.33},
	}, recentSuccessSeries(map[int64]counters{
		3600:  {requestCount: 1, successCount: 0},
		3900:  {requestCount: 3, successCount: 3},
		7200:  {},
		11100: {requestCount: 3, successCount: 1},
	}))
	assert.Empty(t, recentSuccessSeries(nil))
	assert.Empty(t, recentSuccessSeries(map[int64]counters{3600: {}}))
}
