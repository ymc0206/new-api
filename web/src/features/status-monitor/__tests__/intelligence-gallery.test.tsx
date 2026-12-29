/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'

import { IntelligenceHistoryRun } from '@/features/system-settings/operations/intelligence-history-run'
import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'

import {
  type IntelligenceTask,
  intelligenceResultsQueryKey,
} from '../intelligence-api'
import { IntelligenceMonitor } from '../intelligence-monitor'
import { IntelligenceResultCard } from '../intelligence-result-card'
import { buildIntelligenceCards } from '../intelligence-results'

function historyTask(index: number, group = 'standard'): IntelligenceTask {
  return {
    task_id: `gallery-${index}`,
    status: 'failed',
    created_at: 1791613858,
    updated_at: 1791613858,
    group,
    model: `model-${index}`,
    endpoint: 'openai-response',
    error: '',
    result: {
      channels: [
        {
          channel_id: index,
          question_index: 0,
          question_name: 'Pelican',
          latency_ms: 100,
          error: 'Example upstream error',
        },
      ],
    },
  }
}

it.each(['gallery', 'history'])(
  'identifies a local fallback without a Manxue verdict in the %s',
  async (surface) => {
    const task = historyTask(1)
    task.status = 'succeeded'
    task.result = {
      channels: [
        {
          channel_id: 0,
          question_index: 0,
          question_name: 'Pelican',
          group: task.group,
          model: task.model,
          endpoint: 'external',
          fallback_source: 'local',
          external_error:
            'External intelligence test did not complete successfully',
          has_html: true,
          html: '<html><body>Fresh local artwork</body></html>',
          latency_ms: 100,
          error: '',
        },
      ],
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(
      ['status-monitor', 'intelligence-result', task.task_id],
      task
    )
    const onRetry = vi.fn()
    const view = render(
      <QueryClientProvider client={client}>
        {surface === 'gallery' ? (
          <IntelligenceResultCard
            {...buildIntelligenceCards([task]).cards[0]}
            showGroup={false}
            onGroupSelect={() => {}}
          />
        ) : (
          <IntelligenceHistoryRun
            task={task}
            deleting={false}
            onDelete={() => {}}
            onRetry={onRetry}
          />
        )}
      </QueryClientProvider>
    )
    try {
      expect(screen.getByText('Local question bank')).toBeVisible()
      expect(screen.queryByText('Normal')).not.toBeInTheDocument()
      expect(screen.queryByText('Manxue AI')).not.toBeInTheDocument()
      await userEvent.click(
        screen.getByRole('button', {
          name: surface === 'gallery' ? 'Enlarge preview' : 'View result',
        })
      )
      expect(
        await within(await screen.findByRole('dialog')).findByTitle(
          'Generated animation preview'
        )
      ).toHaveAttribute(
        'srcdoc',
        expect.stringContaining('Fresh local artwork')
      )
      await userEvent.keyboard('{Escape}')
      if (surface === 'history') {
        await userEvent.click(
          screen.getByRole('button', { name: `Retry model ${task.model}` })
        )
        expect(onRetry).toHaveBeenCalledWith({
          group: task.group,
          model: task.model,
        })
      }
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it.each(['pelican', 'creative', 'candy'])(
  'shows the previous %s result when the latest external test fails',
  async (benchmark) => {
    const previous = historyTask(1)
    previous.status = 'succeeded'
    previous.model = 'same-model'
    previous.reasoning_effort = 'medium'
    previous.result = {
      channels: [
        {
          channel_id: 0,
          question_index: 0,
          question_name: '',
          endpoint: 'external',
          benchmark,
          latency_ms: 100,
          error: '',
          has_html: benchmark !== 'candy',
          html:
            benchmark !== 'candy'
              ? '<html><body>Previous artwork</body></html>'
              : undefined,
          external_result: {
            benchmark,
            status: 'passed',
            answer: 'Previous answer',
          },
        },
      ],
    }
    const latest = historyTask(2)
    latest.model = previous.model
    latest.reasoning_effort = 'high'
    latest.created_at = previous.created_at + 60
    latest.result = {
      channels: [
        {
          ...previous.result.channels[0],
          has_html: false,
          html: undefined,
          external_result: undefined,
          error: 'Intelligence test request failed',
        },
      ],
    }
    const card = buildIntelligenceCards([latest, previous]).cards[0]
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(
      ['status-monitor', 'intelligence-result', previous.task_id],
      previous
    )
    const view = render(
      <QueryClientProvider client={client}>
        <IntelligenceResultCard
          {...card}
          showGroup={false}
          onGroupSelect={() => {}}
        />
      </QueryClientProvider>
    )
    try {
      expect(screen.getByText('Previous result')).toBeVisible()
      expect(screen.getByLabelText('Reasoning Effort: medium')).toBeVisible()
      expect(
        screen.getByText(
          'Latest test failed; showing the last successful result.'
        )
      ).toBeVisible()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(card.status).toBe('failed')
      expect(view.container.querySelector('time')).toHaveAttribute(
        'datetime',
        new Date(previous.created_at * 1000).toISOString()
      )
      if (benchmark === 'candy') {
        expect(screen.getByText('Previous answer')).toBeVisible()
      } else {
        await userEvent.click(
          screen.getByRole('button', { name: 'Enlarge preview' })
        )
        const dialog = await screen.findByRole('dialog')
        expect(
          within(dialog).getByText('Intelligence test request failed')
        ).toBeVisible()
        expect(
          within(dialog).getByTitle('Generated animation preview')
        ).toHaveAttribute('srcdoc', expect.stringContaining('Previous artwork'))
      }
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it.each(['group', 'model', 'benchmark', 'future', 'failed'])(
  'does not substitute an unrelated or unavailable previous result (%s)',
  (difference) => {
    const previous = historyTask(1)
    previous.model = 'same-model'
    previous.result = {
      channels: [
        {
          channel_id: 0,
          question_index: 0,
          question_name: '',
          endpoint: 'external',
          benchmark: 'candy',
          error: '',
          latency_ms: 100,
          external_result: {
            benchmark: 'candy',
            status: 'passed',
            answer: '21',
          },
        },
      ],
    }
    const latest = structuredClone(previous)
    latest.task_id = 'latest'
    if (!latest.result) throw new Error('Expected a result fixture')
    latest.result.channels[0].error = 'Intelligence test request failed'
    latest.result.channels[0].external_result = undefined
    if (difference === 'group') previous.group = 'other-group'
    if (difference === 'model') previous.model = 'other-model'
    if (difference === 'benchmark') {
      previous.result.channels[0].benchmark = 'pelican'
    }
    if (difference === 'failed') previous.result.channels[0].error = 'Failed'
    const history =
      difference === 'future' ? [previous, latest] : [latest, previous]
    const card = buildIntelligenceCards(history).cards.find(
      (item) => item.task === latest
    )
    expect(card?.fallback).toBeUndefined()
    expect(card?.status).toBe('failed')
  }
)

it.each([
  { retryCount: undefined, error: 'Example upstream error' },
  { retryCount: 0, error: '' },
  { retryCount: 1, error: '' },
  { retryCount: 5, error: 'Example upstream error' },
])(
  'shows only positive retry counts ($retryCount) on result cards',
  ({ retryCount, error }) => {
    const task = historyTask(1)
    if (!task.result) throw new Error('Expected a result fixture')
    const channel = {
      ...task.result.channels[0],
      retry_count: retryCount,
      error,
    }
    const client = new QueryClient({
      defaultOptions: { queries: { enabled: false, retry: false } },
    })
    const view = render(
      <QueryClientProvider client={client}>
        <IntelligenceResultCard
          id='retry-result'
          task={task}
          channel={channel}
          group={task.group}
          model={task.model}
          status={error ? 'failed' : 'succeeded'}
          showGroup={false}
          onGroupSelect={() => {}}
        />
      </QueryClientProvider>
    )
    try {
      if (retryCount && retryCount > 0) {
        expect(screen.getByText(`Retry Times: ${retryCount}`)).toBeVisible()
      } else {
        expect(screen.queryByText(/Retry Times/)).not.toBeInTheDocument()
      }
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it.each([
  { surface: 'gallery', status: 'passed', label: 'Passed', chinese: '通过' },
  {
    surface: 'gallery',
    status: 'incorrect',
    label: 'Incorrect answer',
    chinese: '答案不符',
  },
  { surface: 'history', status: 'passed', label: 'Passed', chinese: '通过' },
  {
    surface: 'history',
    status: 'incorrect',
    label: 'Incorrect answer',
    chinese: '答案不符',
  },
])(
  'renders the $status candy verdict and formatted answer in $surface',
  async ({ surface, status, label, chinese }) => {
    const i18n = createInstance()
    await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en, zh } })
    const task = historyTask(1)
    task.status = 'succeeded'
    if (!task.result) throw new Error('Expected a result fixture')
    const channel = {
      ...task.result.channels[0],
      error: '',
      external_result: {
        benchmark: 'candy',
        status,
        answer:
          'Minimum **21** candies. Formula: \\(7+4=11\\).\n\n- Choose 9 round candies.\n- Choose 12 star candies.\n\n<script>alert("unsafe")</script>',
      },
    }
    task.result.channels = [channel]
    const client = new QueryClient({
      defaultOptions: { queries: { enabled: false, retry: false } },
    })
    const view = render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          {surface === 'gallery' ? (
            <IntelligenceResultCard
              id='external-result'
              task={task}
              channel={channel}
              group={task.group}
              model={task.model}
              status='succeeded'
              showGroup={false}
              onGroupSelect={() => {}}
            />
          ) : (
            <IntelligenceHistoryRun
              task={task}
              deleting={false}
              onDelete={() => {}}
              onRetry={() => {}}
            />
          )}
        </I18nextProvider>
      </QueryClientProvider>
    )
    try {
      expect(screen.getByText('21')).toBeVisible()
      expect(screen.getByText('21').tagName).toBe('STRONG')
      expect(screen.getByText('Candy test')).toBeVisible()
      expect(screen.getByText(label)).toBeVisible()
      expect(screen.queryByText(status)).not.toBeInTheDocument()
      const answerList = screen
        .getByText('Choose 9 round candies.')
        .closest('ul')
      if (!answerList) throw new Error('Expected a formatted answer list')
      expect(within(answerList).getAllByRole('listitem')).toHaveLength(2)
      expect(view.container.querySelector('.katex')).not.toBeNull()
      expect(view.container.querySelector('script')).toBeNull()
      expect(view.container.querySelector('.max-h-40, .max-h-32')).toBeNull()
      await act(async () => {
        await i18n.changeLanguage('zh')
      })
      expect(screen.getByText('糖果检测')).toBeVisible()
      expect(screen.getByText(chinese)).toBeVisible()
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it.each([
  {
    tokensPerSecond: 25.4,
    average: false,
    title: 'Sustained tokens per second',
  },
  { tokensPerSecond: 12.3, average: true, title: 'Average TPS' },
])(
  'shows available TPS and identifies whether it is average or sustained',
  ({ tokensPerSecond, average, title }) => {
    const task = historyTask(1)
    if (!task.result) throw new Error('Expected a result fixture')
    const channel = {
      ...task.result.channels[0],
      error: '',
      tokens_per_second: tokensPerSecond,
      average_tps: average,
    }
    const client = new QueryClient({
      defaultOptions: { queries: { enabled: false, retry: false } },
    })
    const view = render(
      <QueryClientProvider client={client}>
        <IntelligenceResultCard
          id='throughput-result'
          task={task}
          channel={channel}
          group={task.group}
          model={task.model}
          status='succeeded'
          showGroup={false}
          onGroupSelect={() => {}}
        />
      </QueryClientProvider>
    )
    try {
      expect(screen.getByTitle(title)).toHaveTextContent(
        average ? 'Average TPS' : 'TPS'
      )
      expect(screen.getByTitle(title)).toHaveTextContent(
        tokensPerSecond.toFixed(1)
      )
      const metrics = screen.getByTitle('Latency').parentElement
      expect(metrics).toHaveClass('flex-wrap')
      expect(metrics).toContainElement(screen.getByTitle(title))
      expect(metrics).not.toContainElement(view.container.querySelector('time'))
      expect(view.container.querySelector('time')).toHaveClass('shrink-0')
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it.each([
  { error: '', label: '正常', quality: 'normal', ribbon: '正常' },
  { error: '', label: '参考', quality: 'normal', ribbon: 'For reference' },
  {
    error: '',
    label: '疑似降智',
    quality: 'degraded',
    ribbon: '疑似降智',
  },
  {
    error: 'External intelligence test request failed',
    label: '',
    quality: '',
    ribbon: 'Failed',
  },
])(
  'keeps the artwork visible without classifier explanations in the preview',
  async ({ error, label, quality, ribbon }) => {
    const task = historyTask(1)
    if (!task.result) throw new Error('Expected a result fixture')
    const channel = {
      ...task.result.channels[0],
      group: task.group,
      model: task.model,
      error,
      has_html: true,
      html: '<!doctype html><html><body><svg></svg></body></html>',
      external_result: label
        ? {
            benchmark: 'html',
            status: 'succeeded',
            label,
            quality,
            reason: 'Classifier assessment detail',
          }
        : undefined,
    }
    task.result.channels = [channel]
    const client = new QueryClient()
    client.setQueryData(
      ['status-monitor', 'intelligence-result', task.task_id],
      task
    )
    const view = render(
      <QueryClientProvider client={client}>
        <IntelligenceResultCard
          id='classified-result'
          task={task}
          channel={channel}
          group={task.group}
          model={task.model}
          status={error ? 'failed' : 'succeeded'}
          showGroup={false}
          onGroupSelect={() => {}}
        />
      </QueryClientProvider>
    )
    try {
      const preview = screen.getByRole('button', { name: 'Enlarge preview' })
      expect(preview).toBeVisible()
      expect(screen.getByText(ribbon)).toBeVisible()
      expect(
        screen.queryByText(error || 'Classifier assessment detail')
      ).not.toBeInTheDocument()
      await userEvent.click(preview)
      const dialog = await screen.findByRole('dialog')
      expect(dialog).not.toHaveTextContent('Manxue AI')
      expect(dialog).not.toHaveTextContent(ribbon)
      expect(
        within(dialog).queryByText('Classifier assessment detail')
      ).not.toBeInTheDocument()
    } finally {
      view.unmount()
      client.clear()
    }
  }
)

it('keeps cached cards and group tabs available when refresh fails, and recovers on retry', async () => {
  const user = userEvent.setup()
  const task = historyTask(1)
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { history: [task] } },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    const model = await screen.findByLabelText('Model: model-1')
    get.mockRejectedValueOnce(new Error('Offline'))
    await act(async () => {
      await client.refetchQueries({ queryKey: intelligenceResultsQueryKey })
    })
    expect(
      await screen.findByText(
        'Refresh failed. Showing the last available data.'
      )
    ).toBeVisible()
    expect(model).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(
        screen.queryByText('Refresh failed. Showing the last available data.')
      ).not.toBeInTheDocument()
    )
    expect(screen.getByLabelText('Model: model-1')).toBe(model)
  } finally {
    view.unmount()
    client.clear()
  }
})

it('stops automatic history requests while the page is hidden', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { history: [historyTask(1)] } },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    await screen.findByLabelText('Model: model-1')
    act(() => focusManager.setFocused(false))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65000)
    })
    expect(get).toHaveBeenCalledTimes(1)
    // Resume with explicitly stale data; interval-only fake timers do not
    // advance the wall clock used to decide whether focus should refetch.
    await act(async () => {
      await client.invalidateQueries({
        queryKey: intelligenceResultsQueryKey,
        refetchType: 'none',
      })
    })
    await act(async () => focusManager.setFocused(true))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  } finally {
    view.unmount()
    client.clear()
    focusManager.setFocused(undefined)
    vi.useRealTimers()
  }
})

it('limits each group to 20 cards without search or status controls', async () => {
  const channels = Array.from({ length: 24 }, (_, index) => ({
    group: 'standard',
    model: `model-${index}`,
    endpoint: 'openai-response',
    channel_id: index,
    question_index: 0,
    question_name: 'Pelican',
    latency_ms: 100,
    error: 'Example upstream error',
  }))
  const history = [
    { ...historyTask(0), groups: channels, result: { channels } },
  ]
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { history } },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    await screen.findByLabelText('Model: model-0')
    expect(screen.getAllByLabelText(/^Model: /)).toHaveLength(20)
    expect(screen.queryByLabelText('Model: model-23')).not.toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: 'Status' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'standard' })).toHaveTextContent(
      '20'
    )
    expect(screen.getByRole('tab', { name: 'All' })).toHaveTextContent('20')
  } finally {
    view.unmount()
    client.clear()
  }
})

it('filters by a card group with the keyboard and returns to all groups', async () => {
  const user = userEvent.setup()
  const pending = {
    ...historyTask(2, 'premium'),
    status: 'pending' as const,
    result: undefined,
  }
  const history = [
    historyTask(1, 'standard'),
    pending,
    historyTask(3, 'premium'),
  ]
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { history } },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    const groupButton = (
      await screen.findAllByRole('button', { name: 'Filter by group premium' })
    )[0]
    groupButton.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('tab', { name: 'premium' })).toHaveClass(
      'data-active:bg-primary/10'
    )
    expect(screen.getByRole('tab', { name: 'premium' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(screen.queryByLabelText('Model: model-1')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/^Model: /)).toHaveLength(2)
    expect(screen.getByLabelText('Model: model-2')).toBeVisible()
    const card = screen
      .getByLabelText('Model: model-3')
      .closest('[data-slot=card]') as HTMLElement
    expect(within(card).getByText('Pelican')).toBeVisible()
    await user.click(screen.getByRole('tab', { name: 'All' }))
    expect(screen.getAllByLabelText(/^Model: /)).toHaveLength(3)
  } finally {
    view.unmount()
    client.clear()
  }
})

it('caps groups independently after expanding multi-model runs, retaining newest results', () => {
  const history = Array.from({ length: 12 }, (_, index) => {
    const channels = ['standard', 'premium'].flatMap((group) =>
      ['a', 'b'].map((model, channel_id) => ({
        group,
        model,
        channel_id,
        endpoint: 'openai-response',
        question_index: 0,
        question_name: 'Pelican',
        latency_ms: 100,
        error: '',
      }))
    )
    return {
      ...historyTask(index),
      created_at: 1791613858 - index * 60,
      groups: channels,
      result: { channels },
    }
  })
  const result = buildIntelligenceCards(history)
  expect(result.cards).toHaveLength(40)
  expect([...result.groupCounts]).toEqual([
    ['premium', 20],
    ['standard', 20],
  ])
  expect(result.cards.some((card) => card.task.task_id === 'gallery-9')).toBe(
    true
  )
  expect(result.cards.some((card) => card.task.task_id === 'gallery-10')).toBe(
    false
  )
})

it('defers new preview requests during scrolling and preserves an already visible document', async () => {
  let intersect: (visible: boolean) => void = () => undefined
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = (visible) =>
          callback(
            [{ isIntersecting: visible } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
      }
      observe() {}
      disconnect() {}
    }
  )
  const task = historyTask(0)
  task.result = {
    channels: [
      {
        channel_id: 0,
        question_index: 0,
        question_name: 'Pelican',
        latency_ms: 100,
        error: '',
        html: '<html><body>Preview</body></html>',
      },
    ],
  }
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data: url.endsWith('/gallery-0') ? task : { history: [task] },
    },
  }))
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    await screen.findByLabelText('Model: model-0')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const panel = screen.getByRole('tabpanel')
    fireEvent.scroll(panel)
    act(() => intersect(true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160)
    })
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/status-monitor/intelligence/results',
    ])
    expect(
      screen.queryByTitle('Generated animation preview')
    ).not.toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    vi.useRealTimers()
    const frame = await screen.findByTitle('Generated animation preview')
    fireEvent.scroll(panel)
    expect(screen.getByTitle('Generated animation preview')).toBe(frame)
  } finally {
    view.unmount()
    client.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('groups the latest 20 cards in All by tab order, newest first within each group', async () => {
  const history = Array.from({ length: 27 }, (_, index) => ({
    ...historyTask(index, index % 2 ? 'standard' : 'premium'),
    created_at: 1791613858 + Math.floor(index / 2) * 60,
  }))
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        history,
        group_order: ['standard', 'premium'],
      },
    },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    await screen.findByRole('tab', { name: 'All' })
    expect(
      screen.getAllByLabelText(/^Model: /).map((el) => el.textContent)
    ).toEqual(
      [
        25, 23, 21, 19, 17, 15, 13, 11, 9, 7, 26, 24, 22, 20, 18, 16, 14, 12,
        10, 8,
      ].map((index) => `model-${index}`)
    )
    expect(screen.getByRole('tab', { name: 'All' })).toHaveTextContent('20')
    expect(
      screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))
    ).toEqual(['All', 'standard', 'premium'])
    await userEvent.setup().click(screen.getByRole('tab', { name: 'premium' }))
    expect(screen.getAllByLabelText(/^Model: /)).toHaveLength(14)
    expect(screen.getByLabelText('Model: model-0')).toBeVisible()
  } finally {
    view.unmount()
    client.clear()
  }
})

it('keeps batch models in their configured order when results arrive out of order', () => {
  const task = historyTask(0)
  task.groups = ['a', 'b'].map((model) => ({
    group: 'standard',
    model,
    endpoint: 'openai-response',
  }))
  task.status = 'running'
  if (!task.result) throw new Error('Expected a result fixture')
  task.result = {
    channels: [{ ...task.result.channels[0], group: 'standard', model: 'b' }],
  }
  task.state = {
    total: 2,
    processed: 1,
    progress: 50,
    models: [
      { group: 'standard', model: 'a', total: 1, processed: 0, failed: 0 },
      { group: 'standard', model: 'b', total: 1, processed: 1, failed: 0 },
    ],
  }
  expect(
    buildIntelligenceCards([task]).cards.map((card) => card.model)
  ).toEqual(['a', 'b'])
})

it('sorts versioned model names in natural numeric order', () => {
  const task = historyTask(0)
  task.status = 'running'
  task.groups = [
    'gpt-6.1-sol',
    'gpt-6.3-astra',
    'gpt-6-astra',
    'gpt-6.2-astra',
  ].map((model) => ({
    group: 'standard',
    model,
    endpoint: 'openai-response',
  }))
  task.result = { channels: [] }

  expect(
    buildIntelligenceCards([task]).cards.map((card) => card.model)
  ).toEqual(['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'])
})

it('orders cards by newest test then model number and preserves effort across tabs', async () => {
  const history = ['high', 'low'].map((reasoning_effort, index) => {
    const task = historyTask(index, 'codex-pro')
    const channel = task.result?.channels[0]
    if (!channel) throw new Error('Expected a result fixture')
    const groups = ['gpt-6-astra', 'gpt-5.6-sol'].map((model) => ({
      group: task.group,
      model,
      endpoint: task.endpoint,
      reasoning_effort,
    }))
    return {
      ...task,
      created_at: task.created_at - index * 600,
      groups,
      result: {
        channels: groups.map(({ group, model }) => ({
          ...channel,
          group,
          model,
        })),
      },
    }
  })
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false } },
  })
  client.setQueryData(intelligenceResultsQueryKey, { history })
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceMonitor />
    </QueryClientProvider>
  )
  try {
    for (const tab of ['All', 'codex-pro']) {
      await userEvent.click(screen.getByRole('tab', { name: tab }))
      const titles = screen.getAllByLabelText(/^Model: /)
      expect(titles.map((title) => title.textContent)).toEqual([
        'gpt-5.6-sol',
        'gpt-6-astra',
        'gpt-5.6-sol',
        'gpt-6-astra',
      ])
      for (const [index, effort] of ['high', 'high', 'low', 'low'].entries()) {
        const header = titles[index].closest(
          '[data-slot=card-header]'
        ) as HTMLElement
        expect(
          within(header).getByLabelText(`Reasoning Effort: ${effort}`)
        ).toHaveTextContent(effort)
      }
    }
  } finally {
    view.unmount()
    client.clear()
  }
})

it('shows the group beside the model outside all-groups view', () => {
  const task = historyTask(0)
  task.status = 'succeeded'
  if (!task.result) throw new Error('Expected a result fixture')
  const channel = {
    ...task.result.channels[0],
    group: 'codex-pro-旗舰',
    model: 'gpt-6-astra',
    error: '',
  }
  task.result = { channels: [channel] }
  const client = new QueryClient()
  const view = render(
    <QueryClientProvider client={client}>
      <IntelligenceResultCard
        id='group-badge-result'
        task={task}
        channel={channel}
        group={channel.group}
        model={channel.model}
        status='succeeded'
        showGroup={false}
        onGroupSelect={() => {}}
      />
    </QueryClientProvider>
  )

  try {
    expect(screen.getByLabelText('Model: gpt-6-astra')).toBeVisible()
    expect(screen.getByText('codex-pro-旗舰')).toBeVisible()
  } finally {
    view.unmount()
    client.clear()
  }
})

it.each(['pending', 'running', 'failed', 'succeeded'] as const)(
  'keeps the same tile ratio for %s cards, including long content',
  (status) => {
    const task = historyTask(0)
    const error =
      status === 'failed'
        ? 'Upstream request failed with a detailed diagnostic. '.repeat(30)
        : ''
    const model = 'a-very-long-model-name-that-must-not-change-the-card-height'
    const client = new QueryClient({
      defaultOptions: { queries: { enabled: false } },
    })
    const channel =
      status === 'succeeded'
        ? {
            channel_id: 0,
            question_index: 0,
            question_name: 'Pelican',
            latency_ms: 100,
            error: '',
          }
        : undefined
    const view = render(
      <QueryClientProvider client={client}>
        <IntelligenceResultCard
          id='layout'
          task={{ ...task, error }}
          group='standard'
          model={model}
          status={status}
          channel={channel}
          showGroup={false}
          onGroupSelect={() => {}}
        />
      </QueryClientProvider>
    )
    try {
      const card = screen
        .getByLabelText(`Model: ${model}`)
        .closest('[data-slot=card]')
      expect(card).toHaveClass('rounded-xl', 'overflow-hidden')
      expect(card?.querySelector('[data-slot=card-header]')).toHaveClass(
        'order-last',
        'border-t'
      )
      expect(screen.getByText(model)).toHaveClass('truncate')
      const content = card?.querySelector(
        '[data-slot=intelligence-card-content]'
      )
      expect(content).toHaveClass('relative', 'aspect-[4/3]', 'overflow-hidden')
      expect(content?.firstElementChild).toHaveClass('absolute', 'inset-0')
      if (status === 'failed') {
        expect(
          within(screen.getByRole('alert')).getByText('Failed')
        ).toBeVisible()
        expect(screen.getByRole('alert')).toHaveClass('overflow-auto')
        expect(
          within(content as HTMLElement).queryByRole('progressbar')
        ).not.toBeInTheDocument()
      }
      if (status === 'running' || status === 'pending') {
        expect(content).toHaveAttribute('aria-busy', 'true')
        const label = status === 'running' ? 'Running' : 'Pending'
        expect(screen.getByText(label)).toBeVisible()
        expect(content).toContainElement(screen.getByText(label))
        expect(
          within(content as HTMLElement).getByRole('progressbar', {
            name: `Progress: standard · ${model}`,
          })
        ).toBeVisible()
      }
    } finally {
      view.unmount()
      client.clear()
    }
  }
)
