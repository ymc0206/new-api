package service

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// withSystemTaskRegistry swaps the package registry for the given handlers for
// the duration of a test and restores the original registry afterward.
func withSystemTaskRegistry(t *testing.T, handlers ...SystemTaskHandler) {
	t.Helper()
	systemTaskHandlersMu.Lock()
	saved := systemTaskHandlers
	systemTaskHandlers = map[string]SystemTaskHandler{}
	for _, h := range handlers {
		systemTaskHandlers[h.Type()] = h
	}
	systemTaskHandlersMu.Unlock()
	t.Cleanup(func() {
		systemTaskHandlersMu.Lock()
		systemTaskHandlers = saved
		systemTaskHandlersMu.Unlock()
	})
}

type stubScheduledHandler struct {
	taskType string
	enabled  bool
	interval time.Duration
	onRun    func(ctx context.Context, task *model.SystemTask, runnerID string)
}

type stubSystemTaskRunResult struct {
	taskID   string
	taskType string
	err      error
}

func (h *stubScheduledHandler) Type() string { return h.taskType }

func (h *stubScheduledHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	if h.onRun != nil {
		h.onRun(ctx, task, runnerID)
	}
}

func (h *stubScheduledHandler) Enabled() bool           { return h.enabled }
func (h *stubScheduledHandler) Interval() time.Duration { return h.interval }
func (h *stubScheduledHandler) NewPayload() any         { return nil }

func countSystemTasks(t *testing.T, taskType string) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(&model.SystemTask{}).Where("type = ?", taskType).Count(&count).Error)
	return count
}

func TestSystemTaskSchedulerCreatesWhenDueAndDedups(t *testing.T) {
	truncate(t)

	handler := &stubScheduledHandler{taskType: "test_scheduled", enabled: true, interval: time.Minute}
	withSystemTaskRegistry(t, handler)

	runSystemTaskScheduler()
	require.Equal(t, int64(1), countSystemTasks(t, handler.taskType))

	// An active (pending) row already exists, so a second pass must not create
	// another row.
	runSystemTaskScheduler()
	require.Equal(t, int64(1), countSystemTasks(t, handler.taskType))

	// Finish the run; with a fresh updated_at the next run is not due yet.
	latest, err := model.GetLatestSystemTask(handler.taskType)
	require.NoError(t, err)
	require.NotNil(t, latest)
	_, claimed, err := model.ClaimSystemTask(latest.ID, handler.taskType, "runner-a", common.GetTimestamp()+60)
	require.NoError(t, err)
	require.True(t, claimed)
	require.NoError(t, model.FinishSystemTask(latest.TaskID, "runner-a", model.SystemTaskStatusSucceeded, nil, ""))

	runSystemTaskScheduler()
	require.Equal(t, int64(1), countSystemTasks(t, handler.taskType))

	// Backdate the finished row beyond the interval -> the job becomes due again.
	require.NoError(t, model.DB.Model(&model.SystemTask{}).
		Where("task_id = ?", latest.TaskID).
		Update("updated_at", common.GetTimestamp()-120).Error)

	runSystemTaskScheduler()
	require.Equal(t, int64(2), countSystemTasks(t, handler.taskType))
}

func TestSystemTaskSchedulerSkipsDisabled(t *testing.T) {
	truncate(t)

	handler := &stubScheduledHandler{taskType: "test_disabled", enabled: false, interval: time.Minute}
	withSystemTaskRegistry(t, handler)

	runSystemTaskScheduler()
	assert.Equal(t, int64(0), countSystemTasks(t, handler.taskType))
}

func TestSystemTaskClaimPassDispatchesByType(t *testing.T) {
	truncate(t)

	ran := make(chan stubSystemTaskRunResult, 1)
	handler := &stubScheduledHandler{
		taskType: "test_dispatch",
		enabled:  true,
		interval: time.Minute,
		onRun: func(_ context.Context, task *model.SystemTask, runnerID string) {
			ran <- stubSystemTaskRunResult{
				taskType: task.Type,
				err:      model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, nil, ""),
			}
		},
	}
	withSystemTaskRegistry(t, handler)

	_, err := model.CreateSystemTask(handler.taskType, nil, nil)
	require.NoError(t, err)

	var running sync.WaitGroup
	defer running.Wait()
	runSystemTaskClaimPass(t.Context(), "runner-dispatch", &running)

	select {
	case got := <-ran:
		require.NoError(t, got.err)
		assert.Equal(t, handler.taskType, got.taskType)
	case <-time.After(2 * time.Second):
		t.Fatal("claimed task was not dispatched to its handler")
	}

	require.Eventually(t, func() bool {
		latest, err := model.GetLatestSystemTask(handler.taskType)
		return err == nil && latest != nil && latest.Status == model.SystemTaskStatusSucceeded
	}, 2*time.Second, 20*time.Millisecond)
}

func TestSystemTaskClaimPassDispatchesEarliestPendingByType(t *testing.T) {
	truncate(t)

	ran := make(chan stubSystemTaskRunResult, 2)
	handlerA := &stubScheduledHandler{
		taskType: "test_dispatch_a",
		enabled:  true,
		interval: time.Minute,
		onRun: func(_ context.Context, task *model.SystemTask, runnerID string) {
			ran <- stubSystemTaskRunResult{
				taskID: task.TaskID,
				err:    model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, nil, ""),
			}
		},
	}
	handlerB := &stubScheduledHandler{
		taskType: "test_dispatch_b",
		enabled:  true,
		interval: time.Minute,
		onRun: func(_ context.Context, task *model.SystemTask, runnerID string) {
			ran <- stubSystemTaskRunResult{
				taskID: task.TaskID,
				err:    model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, nil, ""),
			}
		},
	}
	withSystemTaskRegistry(t, handlerA, handlerB)

	firstA, err := model.CreateSystemTask(handlerA.taskType, nil, nil)
	require.NoError(t, err)
	secondTaskID, err := model.GenerateSystemTaskID()
	require.NoError(t, err)
	secondA := &model.SystemTask{
		TaskID: secondTaskID,
		Type:   handlerA.taskType,
		Status: model.SystemTaskStatusPending,
	}
	require.NoError(t, model.DB.Create(secondA).Error)
	firstB, err := model.CreateSystemTask(handlerB.taskType, nil, nil)
	require.NoError(t, err)

	var running sync.WaitGroup
	defer running.Wait()
	runSystemTaskClaimPass(t.Context(), "runner-dispatch", &running)

	got := map[string]bool{}
	for range 2 {
		select {
		case result := <-ran:
			require.NoError(t, result.err)
			got[result.taskID] = true
		case <-time.After(2 * time.Second):
			t.Fatal("claimed tasks were not dispatched to their handlers")
		}
	}

	assert.True(t, got[firstA.TaskID])
	assert.True(t, got[firstB.TaskID])
	assert.False(t, got[secondA.TaskID])

	require.Eventually(t, func() bool {
		reloaded, err := model.GetSystemTaskByTaskID(secondA.TaskID)
		return err == nil && reloaded != nil && reloaded.Status == model.SystemTaskStatusPending
	}, 2*time.Second, 20*time.Millisecond)
}

func TestEnqueueSystemTaskReportsCreatedAndExistingActive(t *testing.T) {
	truncate(t)

	first, created, err := EnqueueSystemTask("test_enqueue", map[string]bool{"manual": true})
	require.NoError(t, err)
	require.True(t, created)
	require.NotNil(t, first)

	existing, created, err := EnqueueSystemTask("test_enqueue", nil)
	require.NoError(t, err)
	require.False(t, created)
	require.NotNil(t, existing)
	assert.Equal(t, first.TaskID, existing.TaskID)

	_, claimed, err := model.ClaimSystemTask(first.ID, first.Type, "runner-a", common.GetTimestamp()+60)
	require.NoError(t, err)
	require.True(t, claimed)
	require.NoError(t, model.FinishSystemTask(first.TaskID, "runner-a", model.SystemTaskStatusSucceeded, nil, ""))

	second, created, err := EnqueueSystemTask("test_enqueue", nil)
	require.NoError(t, err)
	require.True(t, created)
	require.NotNil(t, second)
	assert.NotEqual(t, first.TaskID, second.TaskID)
}

type calendarTestHandler struct {
	due      bool
	taskType string
	payload  any
}

func (handler *calendarTestHandler) Type() string {
	if handler.taskType != "" {
		return handler.taskType
	}
	return "test_calendar"
}
func (*calendarTestHandler) Run(context.Context, *model.SystemTask, string) {}
func (handler *calendarTestHandler) ScheduledPayload(time.Time) (any, bool, error) {
	if handler.payload != nil {
		return handler.payload, handler.due, nil
	}
	return map[string]string{"group": "vip"}, handler.due, nil
}

func TestSystemTaskSchedulerCalendarPayload(t *testing.T) {
	truncate(t)
	handler := &calendarTestHandler{}
	withSystemTaskRegistry(t, handler)
	runSystemTaskScheduler()
	assert.EqualValues(t, 0, countSystemTasks(t, handler.Type()))
	handler.due = true
	runSystemTaskScheduler()
	task, err := model.GetLatestSystemTask(handler.Type())
	require.NoError(t, err)
	require.NotNil(t, task)
	var payload map[string]string
	require.NoError(t, task.DecodePayload(&payload))
	assert.Equal(t, "vip", payload["group"])
	runSystemTaskScheduler()
	assert.EqualValues(t, 1, countSystemTasks(t, handler.Type()))
}

func TestSystemTaskIntelligenceConcurrentDispatch(t *testing.T) {
	truncate(t)
	started := make(chan string, 5)
	finished := make(chan error, 5)
	release := make(chan struct{})
	handler := &stubScheduledHandler{taskType: model.SystemTaskTypeIntelligenceTest, onRun: func(_ context.Context, task *model.SystemTask, runnerID string) {
		started <- task.TaskID
		<-release
		finished <- model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, nil, "")
	}}
	withSystemTaskRegistry(t, handler)
	// Close the gate even on failure, and await every dispatched handler before
	// the shared test database is reset by the next test.
	var running sync.WaitGroup
	t.Cleanup(running.Wait)
	dispatched := 0
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
		for range dispatched {
			select {
			case <-finished:
			case <-time.After(5 * time.Second):
				t.Error("handler did not exit")
			}
		}
	})
	var tasks []*model.SystemTask
	for range 5 {
		task, created, err := EnqueueSystemTask(handler.Type(), nil)
		require.NoError(t, err)
		require.True(t, created)
		tasks = append(tasks, task)
	}
	runSystemTaskClaimPass(t.Context(), "first-runner", &running)
	for range 4 {
		select {
		case <-started:
			dispatched++
		case <-time.After(5 * time.Second):
			t.Fatal("four intelligence tasks must start without waiting for completion")
		}
	}
	runSystemTaskClaimPass(t.Context(), "second-runner", &running)
	queued, err := model.GetSystemTaskByTaskID(tasks[4].TaskID)
	require.NoError(t, err)
	assert.Equal(t, model.SystemTaskStatusPending, queued.Status)
	close(release)
	for range 4 {
		require.NoError(t, <-finished)
		dispatched--
	}
	runSystemTaskClaimPass(t.Context(), "second-runner", &running)
	select {
	case id := <-started:
		dispatched++
		assert.Equal(t, tasks[4].TaskID, id)
	case <-time.After(5 * time.Second):
		t.Fatal("queued task did not start after slots were released")
	}
}

// Stable calendar identities remain unique after completion; manual runs are independent.
type intelligenceCalendarTestPayload struct{}

func (intelligenceCalendarTestPayload) SystemTaskScheduleKey() string {
	return "intelligence_schedule_test"
}

func TestSystemTaskSchedulerIntelligenceOverlapsManualRuns(t *testing.T) {
	truncate(t)
	handler := &calendarTestHandler{taskType: model.SystemTaskTypeIntelligenceTest, due: true, payload: intelligenceCalendarTestPayload{}}
	withSystemTaskRegistry(t, handler)
	manual, created, err := EnqueueSystemTask(handler.Type(), nil)
	require.NoError(t, err)
	require.True(t, created)
	_, claimed, err := model.ClaimSystemTask(manual.ID, manual.Type, "manual-runner", common.GetTimestamp()+60)
	require.NoError(t, err)
	require.True(t, claimed)
	runSystemTaskScheduler()
	runSystemTaskScheduler()
	assert.EqualValues(t, 2, countSystemTasks(t, handler.Type()))
	scheduled, err := model.GetLatestSystemTask(handler.Type())
	require.NoError(t, err)
	require.NotEqual(t, manual.TaskID, scheduled.TaskID)
	_, claimed, err = model.ClaimSystemTask(scheduled.ID, scheduled.Type, "schedule-runner", common.GetTimestamp()+60)
	require.NoError(t, err)
	require.True(t, claimed)
	require.NoError(t, model.FinishSystemTask(scheduled.TaskID, "schedule-runner", model.SystemTaskStatusSucceeded, nil, ""))
	runSystemTaskScheduler()
	assert.EqualValues(t, 2, countSystemTasks(t, handler.Type()))
	require.NoError(t, model.FinishSystemTask(manual.TaskID, "manual-runner", model.SystemTaskStatusSucceeded, nil, ""))
}

func TestStopSystemTaskRunnerJoinsSettlementAndPreventsNewClaims(t *testing.T) {
	truncate(t)
	oldMaster := common.IsMasterNode
	common.IsMasterNode = true
	entered, canceled, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	seedUser(t, 1, 900)
	handler := &stubScheduledHandler{taskType: "shutdown_settlement", onRun: func(ctx context.Context, task *model.SystemTask, runnerID string) {
		close(entered)
		<-ctx.Done()
		close(canceled)
		<-release
		_ = model.IncreaseUserQuota(1, 100, false)
		_ = model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, nil, "")
	}}
	withSystemTaskRegistry(t, handler)
	t.Cleanup(func() {
		unblock()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		require.NoError(t, StopSystemTaskRunner(ctx))
		systemTaskRunner.mu.Lock()
		systemTaskRunner.cancel, systemTaskRunner.done, systemTaskRunner.stopped = nil, nil, false
		systemTaskRunner.mu.Unlock()
		common.IsMasterNode = oldMaster
	})
	first, err := model.CreateSystemTask(handler.taskType, nil, nil)
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	StartSystemTaskRunner()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("runner did not claim settlement")
	}

	expired, stop := context.WithCancel(ctx)
	stop()
	require.ErrorIs(t, StopSystemTaskRunner(expired), context.Canceled)
	select {
	case <-canceled:
	case <-ctx.Done():
		t.Fatal("runner did not cancel handler")
	}
	done := make(chan error, 1)
	go func() { done <- StopSystemTaskRunner(ctx) }()
	StartSystemTaskRunner() // A concurrent startup cannot re-enable claims.
	select {
	case err := <-done:
		t.Fatalf("stop returned before settlement: %v", err)
	default:
	}
	unblock()
	require.NoError(t, <-done)
	require.NoError(t, StopSystemTaskRunner(expired))
	var user model.User
	require.NoError(t, model.DB.First(&user, 1).Error)
	assert.Equal(t, 1000, user.Quota)
	finished, err := model.GetSystemTaskByTaskID(first.TaskID)
	require.NoError(t, err)
	assert.Equal(t, model.SystemTaskStatusSucceeded, finished.Status)
	second, _, err := EnqueueSystemTask(handler.taskType, nil)
	require.NoError(t, err)
	StartSystemTaskRunner()
	require.NoError(t, StopSystemTaskRunner(ctx))
	pending, err := model.GetSystemTaskByTaskID(second.TaskID)
	require.NoError(t, err)
	assert.Equal(t, model.SystemTaskStatusPending, pending.Status)
}
