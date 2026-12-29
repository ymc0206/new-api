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
// @vitest-environment happy-dom
import assert from 'node:assert/strict'

import { Window } from 'happy-dom'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

const domWindow = new Window()
for (const key of [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'SVGElement',
  'Node',
  'Element',
  'MouseEvent',
  'MutationObserver',
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: domWindow[key],
  })
}
let reduceMotion = true
Object.defineProperty(domWindow, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    matches: query !== '(prefers-reduced-motion: reduce)' || reduceMotion,
    addEventListener() {},
    removeEventListener() {},
  }),
})
Object.defineProperty(globalThis, 'getComputedStyle', {
  configurable: true,
  value: domWindow.getComputedStyle.bind(domWindow),
})
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  configurable: true,
  value: (callback: FrameRequestCallback) => setTimeout(callback, 0),
})
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  configurable: true,
  value: (handle: number) => clearTimeout(handle),
})

const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { fireEvent, render, within } = await import('@testing-library/react')
const { createInstance } = await import('i18next')
const { I18nextProvider, initReactI18next } = await import('react-i18next')
const { api } = await import('@/lib/api')
const { useAuthStore } = await import('@/stores/auth-store')
const { DEFAULT_CURRENCY_CONFIG, useSystemConfigStore } =
  await import('@/stores/system-config-store')
const { Lottery } = await import('..')
const { LotteryBatchResults } = await import('../lottery-batch-results')
const { lotteryOdds } = await import('../lottery-odds')
const { LotterySettingsDialog } = await import('../lottery-settings-dialog')
const originalAdapter = api.defaults.adapter

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: { en: { translation: {} } },
})

const reactTestGlobals = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
reactTestGlobals.IS_REACT_ACT_ENVIRONMENT = true

const baseStatus = {
  available_chances: 0,
  weekly_spend_quota: 0,
  weekly_target_quota: 25_000_000,
  weekly_earned_chances: 0,
  weekly_chance_limit: 5,
  today_spend_quota: 0,
  daily_active_quota: 10_000_000,
  today_active: false,
  current_streak: 1,
  pity_draws_remaining: 0,
  rules: {
    weekly_spend_amount: 50,
    weekly_chance_limit: 5,
    daily_active_amount: 20,
    pity_draw_limit: 10,
    streak_rewards: [],
  },
  prizes: [
    { type: 'quota_1', amount: 1, probability: 50 },
    { type: 'quota_5', amount: 5, probability: 20 },
    { type: 'quota_8', amount: 8, probability: 5 },
    { type: 'none', amount: 0, probability: 25 },
  ],
  recent_draws: [],
  recent_activity: [],
} as const

async function flushRequests() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe('lottery center', () => {
  afterAll(() => domWindow.close())
  afterEach(() => {
    reduceMotion = true
    api.defaults.adapter = originalAdapter
    useSystemConfigStore.getState().setConfig({
      currency: { ...DEFAULT_CURRENCY_CONFIG },
    })
  })

  beforeEach(() => {
    document.body.replaceChildren()
    useAuthStore.getState().auth.setUser(null)
  })

  test('disables drawing when no chance is available', async () => {
    api.defaults.adapter = async (config) => {
      const data = config.url?.includes('/draws/self')
        ? {
            success: true,
            data: { items: [], total: 0, page: 1, page_size: 10 },
          }
        : { success: true, data: baseStatus }
      return {
        data,
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Lottery />
        </I18nextProvider>
      )
      await flushRequests()
    })

    const page = within(container)
    const title = page.getByRole('heading', {
      name: 'Lottery Center',
      level: 2,
    })
    expect(title.querySelector('svg, img')).toBeNull()
    expect(
      title
        .closest('header')
        ?.contains(page.getByRole('button', { name: 'Lottery records' }))
    ).toBe(true)
    expect(
      page.getByRole<HTMLButtonElement>('button', { name: 'Draw once' })
        .disabled
    ).toBe(true)
    expect(
      page.getByRole<HTMLButtonElement>('button', { name: 'Draw 10 times' })
        .disabled
    ).toBe(true)
    assert.match(container.textContent || '', /every \$50 spent/)
    assert.match(container.textContent || '', /Spend \$20 in a single day/)
    expect(
      within(container).queryByRole('button', { name: 'Campaign' })
    ).toBeNull()
    expect(
      within(container).queryByRole('button', { name: 'Chance grants' })
    ).toBeNull()
    assert.ok(container.querySelector('[data-testid="lottery-mystery-card"]'))
    const rulesGrid = container.querySelector(
      '[data-testid="lottery-rules-grid"]'
    )
    assert.ok(rulesGrid)
    expect(rulesGrid.classList.contains('sm:grid-cols-2')).toBe(true)
    expect(rulesGrid.classList.contains('grid-cols-1')).toBe(true)
    const activity = page.getByRole('group', { name: 'Current streak' })
    expect(activity.classList.contains('grid-cols-7')).toBe(true)
    expect(activity.querySelectorAll('[aria-current="date"]')).toHaveLength(1)
    const overview = container.querySelector('[data-testid="lottery-overview"]')
    assert.ok(overview)
    expect(
      overview.compareDocumentPosition(rulesGrid) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      container.querySelector(
        '[role="progressbar"][aria-label="Weekly spending"]'
      )
    ).not.toBeNull()
    expect(
      container.querySelector('[role="progressbar"][aria-label="Today spent"]')
    ).not.toBeNull()
    const streak = container.querySelector(
      '[data-testid="lottery-current-streak"]'
    )
    assert.equal(streak?.textContent?.replaceAll(/\s/g, ''), '1day')
    assert.doesNotMatch(container.textContent || '', /1 days/)
    expect(container.textContent).toContain('No lottery chances available')
    const emptyBatch = container.querySelector<HTMLButtonElement>(
      '[data-testid="lottery-draw-all"]'
    )
    expect(emptyBatch?.disabled).toBe(true)
    expect(emptyBatch?.textContent).toContain('Draw all (0)')
    assert.doesNotMatch(container.textContent || '', /1 Yuan|5 Yuan|8 Yuan/)
    await act(async () => root.unmount())
  })

  test('opens chance grant settings from a visible campaign for administrators', async () => {
    useAuthStore.getState().auth.setUser({ id: 1, username: 'admin', role: 10 })
    const campaign = {
      id: 'festival',
      name: 'Festival gift',
      type: 'event',
      enabled: true,
      chances: 2,
      start_at: 0,
      end_at: 0,
    }
    api.defaults.adapter = async (config) => ({
      data: {
        success: true,
        data: config.url?.endsWith('/config')
          ? { prizes: baseStatus.prizes, grant_rules: [campaign] }
          : { ...baseStatus, grant_rules: [campaign] },
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <Lottery />
      </I18nextProvider>
    )
    try {
      const page = within(document.body)
      const campaignTrigger = await page.findByRole('button', {
        name: 'Campaign',
        description: 'Festival gift',
      })
      expect(campaignTrigger.getAttribute('aria-expanded')).toBe('false')
      expect(within(campaignTrigger).getByText('Festival gift')).toBeTruthy()
      expect(page.queryByText('Receive once during the event')).toBeNull()
      const draw = page.getByRole('button', { name: 'Draw once' })
      expect(
        draw.compareDocumentPosition(campaignTrigger) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      fireEvent.click(campaignTrigger)
      expect(campaignTrigger.getAttribute('aria-expanded')).toBe('true')
      expect(
        await page.findByText('Receive once during the event')
      ).toBeTruthy()
      fireEvent.click(page.getByRole('button', { name: 'Chance grants' }))
      const settings = within(
        await page.findByRole('dialog', { name: 'Lottery management' })
      )
      const grants = await settings.findByRole('tab', { name: 'Chance grants' })
      expect(grants.getAttribute('aria-selected')).toBe('true')
      expect(settings.getByRole('button', { name: 'Event grant' })).toBeTruthy()
    } finally {
      unmount()
    }
  })

  test('keeps the highest drawable prize and draw controls together in mobile reading order', async () => {
    api.defaults.adapter = async (config) => ({
      data: {
        success: true,
        data: {
          ...baseStatus,
          prizes: [
            ...baseStatus.prizes.slice(0, 2),
            { type: 'top', name: 'Festival reward', amount: 8, probability: 5 },
            {
              type: 'disabled',
              name: 'Disabled prize',
              amount: 50,
              probability: 0,
            },
            baseStatus.prizes[3],
          ],
        },
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <Lottery />
      </I18nextProvider>
    )
    try {
      const page = within(document.body)
      const overview = within(page.getByTestId('lottery-overview'))
      const prize = await overview.findByRole('heading', {
        name: 'Grand prize',
      })
      const draw = overview.getByRole('button', { name: 'Draw once' })
      expect(
        prize.compareDocumentPosition(draw) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(page.getByText('Festival reward')).toBeTruthy()
      expect(page.getByText('$8')).toBeTruthy()
      expect(page.queryByText('Disabled prize')).toBeNull()
    } finally {
      unmount()
    }
  })

  test.each([1, 10, 21])(
    'keeps both ends of the guarantee bar visible at the theme radius for a %i-draw limit',
    async (limit) => {
      api.defaults.adapter = async (config) => ({
        data: {
          success: true,
          data: {
            ...baseStatus,
            pity_draws_remaining: 1,
            rules: { ...baseStatus.rules, pity_draw_limit: limit },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      })
      const { findByRole, unmount } = render(
        <I18nextProvider i18n={i18n}>
          <Lottery />
        </I18nextProvider>
      )
      try {
        const progress = await findByRole('progressbar', {
          name: 'Grand prize guarantee progress',
        })
        expect(progress.classList).toContain(
          '[&_[data-slot=progress-track]]:rounded-lg'
        )
        if (limit === 10) {
          expect(progress.style.maskImage).toContain(
            'repeating-linear-gradient'
          )
          expect(progress.style.maskSize).toBe('calc(100% + 3px) 100%')
        } else {
          expect(progress.style.maskImage).toBeFalsy()
        }
      } finally {
        unmount()
      }
    }
  )

  test('discloses the configured odds and the guaranteed grand prize rule', async () => {
    api.defaults.adapter = async (config) => ({
      data: {
        success: true,
        data: { ...baseStatus, pity_draws_remaining: 1 },
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <Lottery />
      </I18nextProvider>
    )
    try {
      const page = within(document.body)
      const trigger = await page.findByRole('button', {
        name: 'Draw probabilities',
      })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(trigger)
      const dialog = await page.findByRole('dialog', {
        name: 'Draw probabilities',
        description: /base odds.*awards the highest-value prize/,
      })
      const table = within(dialog).getByRole('table', {
        name: 'Draw probabilities',
      })
      expect(
        within(table).getByRole('row', { name: /\$8 5% 12\.46%/ })
      ).toBeTruthy()
      expect(
        within(table).getByRole('row', { name: /No prize 25% 23\.04%/ })
      ).toBeTruthy()
      expect(within(table).getAllByRole('row')).toHaveLength(5)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    } finally {
      unmount()
    }
  })

  test('opens personal draw records from the page header and closes with Escape', async () => {
    let recordRequests = 0
    api.defaults.adapter = async (config) => {
      const recordsRequest = config.url?.includes('/draws/self')
      if (recordsRequest) recordRequests++
      return {
        data: {
          success: true,
          data: recordsRequest
            ? { items: [], total: 0, page: 1, page_size: 10 }
            : baseStatus,
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <Lottery />
      </I18nextProvider>
    )
    try {
      const page = within(document.body)
      const trigger = page.getByRole('button', { name: 'Lottery records' })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(page.queryByRole('table')).toBeNull()
      expect(recordRequests).toBe(0)

      trigger.focus()
      fireEvent.click(trigger)
      const dialog = await page.findByRole('dialog', {
        name: 'Lottery records',
      })
      const history = within(dialog)
      await history.findByText('No lottery results yet')
      const table = history.getByRole('table', { name: 'Lottery records' })
      expect(table.parentElement?.classList.contains('overflow-x-auto')).toBe(
        true
      )
      expect(
        history.getByRole<HTMLButtonElement>('button', { name: 'Next' })
          .disabled
      ).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')

      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(page.queryByRole('dialog', { name: 'Lottery records' })).toBeNull()
    } finally {
      unmount()
    }
  })

  test('retries a failed records request and paginates the recovered history', async () => {
    let failed = false
    api.defaults.adapter = async (config) => {
      let data: unknown = { success: true, data: baseStatus }
      if (config.url?.includes('/draws/self')) {
        const page = config.url.includes('p=2') ? 2 : 1
        data = failed
          ? {
              success: true,
              data: {
                items: [
                  {
                    id: page,
                    prize: page === 1 ? 'quota_1' : 'none',
                    quota: page === 1 ? 500_000 : 0,
                    status: page === 1 ? 'awarded' : 'no_prize',
                    revoked_at: 0,
                    created_at: 1_786_363_200,
                  },
                ],
                total: 11,
                page,
                page_size: 10,
              },
            }
          : { success: false }
        failed = true
      }
      return { data, status: 200, statusText: 'OK', headers: {}, config }
    }
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <Lottery />
      </I18nextProvider>
    )
    try {
      const page = within(document.body)
      fireEvent.click(page.getByRole('button', { name: 'Lottery records' }))
      const history = within(
        await page.findByRole('dialog', { name: 'Lottery records' })
      )
      fireEvent.click(await history.findByRole('button', { name: 'Retry' }))
      await history.findByText('Awarded')
      const next = history.getByRole<HTMLButtonElement>('button', {
        name: 'Next',
      })
      fireEvent.click(next)
      await history.findByRole('row', { name: /No prize/ })
      expect(next.disabled).toBe(true)
    } finally {
      unmount()
    }
  })

  test('converts USD earning thresholds to site currency and updates after a currency change', async () => {
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...DEFAULT_CURRENCY_CONFIG,
        quotaDisplayType: 'CNY',
        usdExchangeRate: 7,
      },
    })
    api.defaults.adapter = async (config) => ({
      data: {
        success: true,
        data: config.url?.includes('/draws/self')
          ? { items: [], total: 0, page: 1, page_size: 10 }
          : {
              ...baseStatus,
              active_grant_rules: [
                {
                  id: 'recharge',
                  type: 'recharge',
                  name: 'Recharge offer',
                  threshold: 50,
                  chances: 1,
                  enabled: true,
                  start_at: 0,
                  end_at: 0,
                },
              ],
            },
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Lottery />
        </I18nextProvider>
      )
      await flushRequests()
    })

    assert.match(container.textContent || '', /every ¥350 spent/)
    assert.match(container.textContent || '', /Spend ¥140 in a single day/)
    const page = within(container)
    const campaign = page.getByRole('button', { name: 'Campaign' })
    fireEvent.click(campaign)
    assert.match(container.textContent || '', /Recharge threshold:\s*¥350/)
    const grandPrize = page.getByRole('heading', { name: 'Grand prize' })
    expect(
      grandPrize.compareDocumentPosition(campaign) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(page.getByText('¥56')).toBeTruthy()

    await act(async () => {
      useSystemConfigStore.getState().setConfig({
        currency: { ...DEFAULT_CURRENCY_CONFIG },
      })
    })
    assert.match(container.textContent || '', /every \$50 spent/)
    assert.match(container.textContent || '', /Spend \$20 in a single day/)
    assert.match(container.textContent || '', /Recharge threshold:\s*\$50/)
    expect(page.getByText('$8')).toBeTruthy()
    await act(async () => root.unmount())
  })

  test('labels prize amounts as USD even when the site displays CNY', async () => {
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...DEFAULT_CURRENCY_CONFIG,
        quotaDisplayType: 'CNY',
        usdExchangeRate: 7,
      },
    })
    api.defaults.adapter = async (config) => ({
      data: config.url?.endsWith('/config')
        ? {
            success: true,
            data: {
              rules: {
                weekly_spend_amount: 50,
                weekly_chance_limit: 5,
                daily_active_amount: 20,
                streak_rewards: [],
              },
              prizes: [
                {
                  type: 'quota_1',
                  name: '1 元额度',
                  amount: 1,
                  probability: 50,
                },
                { type: 'none', name: 'No prize', amount: 0, probability: 50 },
              ],
              grant_rules: [],
            },
          }
        : { success: true, data: baseStatus },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <LotterySettingsDialog
            open
            onOpenChange={() => {}}
            onSaved={() => {}}
          />
        </I18nextProvider>
      )
      await flushRequests()
    })
    const dialog = document.querySelector('[role="dialog"]')
    assert.ok(dialog)
    assert.match(dialog.textContent || '', /USD/)
    assert.doesNotMatch(dialog.textContent || '', /Yuan/)
    assert.equal(dialog.querySelector('input')?.value, '1 USD')
    await act(async () => root.unmount())
  })

  test.each([
    {
      outcome: 'lower prize',
      heading: 'Won',
      prize: 'quota_5',
      quota: 2_500_000,
      remaining: 3,
      result: '$5',
      announcement: 'Won $5',
    },
    {
      outcome: 'grand prize',
      heading: 'Grand prize',
      prize: 'quota_8',
      quota: 4_000_000,
      remaining: 10,
      result: '$8',
      announcement: 'Won $8',
    },
    {
      outcome: 'miss',
      heading: 'Result',
      prize: 'none',
      quota: 0,
      remaining: 3,
      result: 'No prize this time',
      announcement: 'No prize',
    },
  ])(
    'reveals a $outcome before updating the guarantee progress',
    async (scenario) => {
      reduceMotion = false
      let drawRequested = false
      api.defaults.adapter = async (config) => {
        let data: unknown = {
          ...baseStatus,
          available_chances: 1,
          pity_draws_remaining: 4,
        }
        if (config.url?.endsWith('/draw')) {
          drawRequested = true
          const draw = {
            id: 9,
            prize: scenario.prize,
            quota: scenario.quota,
            status: scenario.quota ? 'awarded' : 'no_prize',
            revoked_at: 0,
            created_at: 1_786_363_200,
          }
          data = {
            draw,
            status: {
              ...baseStatus,
              pity_draws_remaining: scenario.remaining,
              recent_draws: [draw],
            },
          }
        }
        return {
          data: { success: true, data },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }

      const { container, unmount } = render(
        <I18nextProvider i18n={i18n}>
          <Lottery />
        </I18nextProvider>
      )
      try {
        const page = within(container)
        const progress = await page.findByRole('progressbar', {
          name: 'Grand prize guarantee progress',
        })
        const drawButton = page.getByRole<HTMLButtonElement>('button', {
          name: 'Draw once',
        })
        expect(progress.getAttribute('aria-valuenow')).toBe('6')
        expect(progress.getAttribute('aria-valuemax')).toBe('10')
        expect(drawButton.disabled).toBe(false)

        await act(async () => {
          fireEvent.click(drawButton)
          await flushRequests()
        })
        const drawProgress = await page.findByTestId('lottery-draw-progress')
        expect(drawRequested).toBe(true)
        expect(drawButton.disabled).toBe(true)
        expect(
          drawProgress.closest('[role="status"]')?.getAttribute('aria-live')
        ).toBe('polite')
        const revealStage = page.getByTestId('lottery-prize-stage')
        expect(revealStage.getAttribute('data-state')).toBe('drawing')
        expect(revealStage.getAttribute('aria-busy')).toBe('true')
        expect(within(revealStage).queryByText('Result')).toBeNull()
        expect(progress.getAttribute('aria-valuenow')).toBe('6')

        await within(revealStage).findByText(scenario.result, undefined, {
          timeout: 5000,
        })
        expect(revealStage.getAttribute('data-state')).toBe('revealed')
        expect(revealStage.getAttribute('aria-busy')).toBe('false')
        expect(
          within(revealStage).getByRole('heading', { name: scenario.heading })
        ).toBeTruthy()
        expect(page.getByRole('status').textContent).toContain(
          scenario.announcement
        )
        expect(progress.getAttribute('aria-valuenow')).toBe(
          String(10 - scenario.remaining)
        )
        expect(drawButton.disabled).toBe(true)
      } finally {
        unmount()
      }
    }
  )

  test.each([
    { available: 65, count: 10, buttonId: 'lottery-draw-10', requests: [10] },
    { available: 1, count: 1, buttonId: 'lottery-draw-all', requests: [1] },
    { available: 7, count: 7, buttonId: 'lottery-draw-all', requests: [7] },
    { available: 10, count: 10, buttonId: 'lottery-draw-all', requests: [10] },
    { available: 65, count: 65, buttonId: 'lottery-draw-all', requests: [65] },
    {
      available: 100,
      count: 100,
      buttonId: 'lottery-draw-all',
      requests: [100],
    },
    {
      available: 165,
      count: 165,
      buttonId: 'lottery-draw-all',
      requests: [100, 65],
    },
    {
      available: 250,
      count: 100,
      buttonId: 'lottery-draw-all',
      requests: [100, 100],
      failure: 'business',
    },
    {
      available: 250,
      count: 100,
      buttonId: 'lottery-draw-all',
      requests: [100, 100],
      failure: 'network',
    },
  ])(
    'with reduced motion, $buttonId reveals $count of $available draws immediately after the response',
    async (scenario) => {
      const count = scenario.count
      const draws = Array.from({ length: count }, (_, index) => ({
        id: index + 1,
        prize: 'quota_1',
        quota: 500_000,
        status: 'awarded',
        revoked_at: 0,
        created_at: 1_786_363_200,
      }))
      const requests: unknown[] = []
      let finishRequest: () => void
      const pendingResponse = new Promise<void>((resolve) => {
        finishRequest = resolve
      })
      let completed = 0
      api.defaults.adapter = async (config) => {
        let data: unknown = {
          ...baseStatus,
          available_chances: scenario.available - completed,
        }
        if (config.url?.includes('/draws/self')) {
          data = {
            items: draws.slice(0, completed).slice(-10).reverse(),
            total: completed,
            page: 1,
            page_size: 10,
          }
        } else if (config.url?.endsWith('/draw')) {
          const request = JSON.parse(config.data)
          requests.push(request)
          if (requests.length === scenario.requests.length) {
            await pendingResponse
          }
          if ('failure' in scenario && requests.length === 2) {
            if (scenario.failure === 'network') throw new Error('Network error')
            return {
              data: { success: false, message: 'Not enough lottery chances' },
              status: 200,
              statusText: 'OK',
              headers: {},
              config,
            }
          }
          const batch = draws.slice(completed, completed + request.count)
          completed += request.count
          data = {
            draw: batch.at(-1),
            draws: batch,
            status: {
              ...baseStatus,
              available_chances: scenario.available - completed,
              recent_draws: draws.slice(0, completed).slice(-10).reverse(),
            },
          }
        }
        return {
          data: { success: true, data },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      try {
        await act(async () => {
          root.render(
            <I18nextProvider i18n={i18n}>
              <Lottery />
            </I18nextProvider>
          )
          await flushRequests()
        })
        const button = container.querySelector<HTMLButtonElement>(
          `[data-testid="${scenario.buttonId}"]`
        )
        assert.ok(button)
        assert.equal(button.disabled, false)
        const allButton = container.querySelector<HTMLButtonElement>(
          '[data-testid="lottery-draw-all"]'
        )
        assert.ok(allButton)
        expect(allButton.textContent).toContain(
          `Draw all (${scenario.available})`
        )
        expect(allButton.disabled).toBe(false)
        expect(
          container.querySelector<HTMLButtonElement>(
            '[data-testid="lottery-draw-10"]'
          )?.disabled
        ).toBe(scenario.available < 10)
        await act(async () => {
          button.click()
          button.click()
          await flushRequests()
        })
        expect(requests).toEqual(scenario.requests.map((count) => ({ count })))
        expect(button.disabled).toBe(true)
        expect(within(container).getByRole('status').textContent).toContain(
          'Drawing...'
        )
        await act(async () => {
          finishRequest()
          await flushRequests()
        })
        const stage = within(container).getByTestId('lottery-prize-stage')
        expect(stage.getAttribute('aria-busy')).toBe('false')
        const dialog = document.querySelector('[role="dialog"]')
        if (count > 1) {
          assert.ok(dialog)
          expect(dialog.textContent).toContain('Batch draw results')
          expect(dialog.textContent).toContain(`Completed ${count} draws`)
          expect(dialog.textContent).toContain(`$${count}`)
          expect(
            dialog.querySelectorAll('[data-testid="lottery-batch-result"]')
              .length
          ).toBe(count)
          fireEvent.keyDown(dialog, { key: 'Escape' })
          expect(
            within(stage).getByRole('heading', { name: 'Batch draw results' })
          ).toBeTruthy()
        } else {
          expect(dialog).toBeNull()
          expect(container.textContent).toContain('Won $1')
        }
        expect(within(stage).getByText(`$${count}`)).toBeTruthy()
        expect(allButton.textContent).toContain(
          `Draw all (${scenario.available - count})`
        )
        expect(allButton.disabled).toBe(scenario.available === count)
      } finally {
        await act(async () => root.unmount())
        container.remove()
      }
    }
  )

  test.each([true, false])(
    'ten draws reveal cards in order and keep the total hidden until completion (skip=%s)',
    async (skip) => {
      const draws = [1, 0, 8, 5, 1, 1, 0, 0, 0, 0].map((amount, index) => ({
        id: index + 1,
        quota: amount * 500_000,
        prize: amount ? `quota_${amount}` : 'none',
        created_at: 1_786_363_200,
        revoked_at: 0,
        status: amount ? ('awarded' as const) : ('no_prize' as const),
      }))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const onOpenChange = vi.fn()
      const { unmount } = render(
        <I18nextProvider i18n={i18n}>
          <LotteryBatchResults
            draws={draws}
            total={8_000_000}
            open
            onOpenChange={onOpenChange}
            reduceMotion={false}
            grandPrizeTypes={new Set(['quota_8'])}
          />
        </I18nextProvider>
      )
      try {
        const dialog = within(within(document.body).getByRole('dialog'))
        const list = dialog.getByRole('list')
        expect(list.classList.contains('grid-cols-2')).toBe(true)
        expect(list.classList.contains('sm:grid-cols-5')).toBe(true)
        expect(list.getAttribute('aria-busy')).toBe('true')
        expect(dialog.queryByText(/Total reward/)).toBeNull()
        expect(dialog.queryAllByRole('listitem')).toHaveLength(0)
        for (let number = 1; number <= 10; number++) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(190)
          })
          const cards = dialog.getAllByRole('listitem')
          expect(cards).toHaveLength(number)
          expect(cards[number - 1].textContent).toContain(`Draw ${number}`)
          expect(dialog.queryByText(/Total reward/)).toBeNull()
          if (skip) {
            fireEvent.click(
              dialog.getByRole('button', { name: 'Skip animation' })
            )
            break
          }
        }
        if (!skip) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(360)
          })
        }
        expect(list.getAttribute('aria-busy')).toBe('false')
        const cards = dialog.getAllByRole('listitem')
        expect(cards).toHaveLength(10)
        expect(cards[0].textContent).toContain('$1')
        expect(cards[1].textContent).toContain('No prize')
        expect(cards[2].textContent).toContain('Grand prize')
        expect(dialog.getByRole('status').textContent).toContain(
          'Total reward: $16'
        )
        expect(onOpenChange).not.toHaveBeenCalled()
      } finally {
        unmount()
        vi.useRealTimers()
      }
    }
  )

  test('only lower outcomes change hands when a guarantee is due with tied top prizes', () => {
    const prizes = [
      { type: 'off', name: '', amount: 50, probability: 0 },
      { type: 'first', name: '', amount: 8, probability: 5 },
      { type: 'other', name: '', amount: 8, probability: 10 },
      { type: 'none', name: '', amount: 0, probability: 85 },
    ]
    expect(lotteryOdds(prizes, 1).longRun).toEqual([0, 0.9, 0.1, 0])
    expect(lotteryOdds(prizes, 0).longRun).toEqual([0, 0.05, 0.1, 0.85])
  })

  test('leaving the page during a draw prevents the next batch from starting', async () => {
    let resolveDraw: (() => void) | undefined
    const requests: unknown[] = []
    const draws = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      prize: 'none',
      quota: 0,
      status: 'no_prize',
      revoked_at: 0,
      created_at: 1_786_363_200,
    }))
    api.defaults.adapter = async (config) => {
      let data: unknown = { ...baseStatus, available_chances: 165 }
      if (config.url?.endsWith('/draw')) {
        requests.push(JSON.parse(config.data))
        await new Promise<void>((resolve) => {
          resolveDraw = resolve
        })
        data = {
          draws,
          draw: draws.at(-1),
          status: { ...baseStatus, available_chances: 65 },
        }
      } else if (config.url?.includes('/draws/self')) {
        data = { items: [], total: 0, page: 1, page_size: 10 }
      }
      return {
        data: { success: true, data },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <Lottery />
          </I18nextProvider>
        )
        await flushRequests()
      })
      const button = container.querySelector<HTMLButtonElement>(
        '[data-testid="lottery-draw-all"]'
      )
      assert.ok(button)
      await act(async () => {
        button.click()
        await flushRequests()
      })
      expect(button.disabled).toBe(true)
      expect(requests).toEqual([{ count: 100 }])
      assert.ok(resolveDraw)
      await act(async () => root.unmount())
      await act(async () => {
        resolveDraw?.()
        await flushRequests()
      })
      expect(requests).toEqual([{ count: 100 }])
    } finally {
      resolveDraw?.()
      await act(async () => root.unmount())
      container.remove()
    }
  })

  test.each(['business', 'network'])(
    'allows another batch attempt after a %s failure without showing rewards',
    async (failure) => {
      let drawRequests = 0
      api.defaults.adapter = async (config) => {
        if (config.url?.endsWith('/draw')) {
          drawRequests++
          if (failure === 'network') throw new Error('Network error')
          return {
            data: { success: false, message: 'Not enough lottery chances' },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }
        }
        const data = config.url?.includes('/draws/self')
          ? { items: [], total: 0, page: 1, page_size: 10 }
          : { ...baseStatus, available_chances: 10 }
        return {
          data: { success: true, data },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      try {
        await act(async () => {
          root.render(
            <I18nextProvider i18n={i18n}>
              <Lottery />
            </I18nextProvider>
          )
          await flushRequests()
        })
        const button = container.querySelector<HTMLButtonElement>(
          '[data-testid="lottery-draw-10"]'
        )
        assert.ok(button)
        await act(async () => {
          button.click()
          await flushRequests()
        })
        expect(drawRequests).toBe(1)
        expect(button.disabled).toBe(false)
        expect(
          container.querySelector('[data-testid="lottery-draw-progress"]')
        ).toBeNull()
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        expect(container.textContent).not.toContain('Completed 10 draws')
        const stage = within(container).getByTestId('lottery-prize-stage')
        expect(stage.getAttribute('data-state')).toBe('idle')
        expect(within(stage).getByText('$8')).toBeTruthy()
        await act(async () => {
          button.click()
          await flushRequests()
        })
        expect(drawRequests).toBe(2)
      } finally {
        await act(async () => root.unmount())
        container.remove()
      }
    }
  )

  test('lets administrators manage draws and inspect chance grants', async () => {
    useAuthStore.getState().auth.setUser({
      id: 1,
      username: 'admin',
      role: 10,
    })
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...DEFAULT_CURRENCY_CONFIG,
        quotaDisplayType: 'CNY',
        usdExchangeRate: 7,
      },
    })
    let resolveAllRecords: (() => void) | null = null
    let delayAllRecords = true
    let latestAdminUrl = ''
    let latestGrantUrl = ''
    let grantLoadCount = 0
    const manualGrantBodies: Record<string, unknown>[] = []
    let revokeRequested = false
    const dailyRechargeRule = {
      id: 'daily-recharge-repair',
      type: 'recharge',
      name: 'Daily recharge',
      enabled: true,
      threshold: 50,
      limit: 'daily',
      reclaim: false,
      chances: 2,
      start_at: 1_780_000_000,
      end_at: 1_820_000_000,
    } as const
    api.defaults.adapter = async (config) => {
      let data: unknown = {
        success: true,
        data: {
          ...baseStatus,
          grant_rules: [dailyRechargeRule],
          active_grant_rules: [dailyRechargeRule],
        },
      }
      if (config.url?.includes('/revoke')) {
        revokeRequested = true
        data = { success: true, data: null }
      } else if (config.url?.includes('/draws/self')) {
        data = {
          success: true,
          data: { items: [], total: 0, page: 1, page_size: 10 },
        }
      } else if (config.url === '/api/user/lottery/grants/manual') {
        manualGrantBodies.push(
          typeof config.data === 'string'
            ? JSON.parse(config.data)
            : config.data
        )
        data = {
          success: true,
          data: {
            id: 32,
            user_id: 27,
            username: 'draw-user',
            type: 'manual',
            source_name: 'Manual grant',
            event_reference: 'manual:1:test-request',
            chances: 2,
            consumed: 0,
            expires_at: 0,
            created_at: 1_786_363_300,
            operator_user_id: 1,
            detail: 'repair missed recharge grant',
          },
        }
      } else if (config.url?.startsWith('/api/user/lottery/grants?')) {
        grantLoadCount += 1
        latestGrantUrl = config.url
        data = {
          success: true,
          data: {
            items: [
              {
                id: 31,
                user_id: 27,
                username: 'draw-user',
                type: 'recharge_summer',
                source_name: 'Summer recharge',
                event_reference: 'recharge:summer:topup:88',
                chances: 3,
                consumed: 1,
                expires_at: 0,
                created_at: 1_786_363_200,
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        }
      } else if (config.url?.startsWith('/api/user/lottery/draws?')) {
        latestAdminUrl = config.url
        if (delayAllRecords) {
          await new Promise<void>((resolve) => {
            resolveAllRecords = resolve
          })
          delayAllRecords = false
        }
        data = {
          success: true,
          data: {
            items: [
              {
                id: 18,
                user_id: 27,
                username: 'draw-user',
                prize: 'quota_5',
                quota: 2_500_000,
                status: 'awarded',
                event_reference: 'lottery-draw:test-reference',
                revoked_at: 0,
                revoked_by: 0,
                revoke_reason: '',
                created_at: 1_786_363_200,
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        }
      }
      return {
        data,
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Lottery />
        </I18nextProvider>
      )
      await flushRequests()
    })

    const settingsButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('Lottery settings')
    )
    assert.ok(settingsButton)
    await act(async () => {
      settingsButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
    })
    assert.equal(
      document.querySelectorAll('[data-testid="lottery-prize-setting-row"]')
        .length,
      4
    )
    const lotteryDialog = document.querySelector('[role="dialog"]')
    assert.match(lotteryDialog?.textContent || '', /USD/)
    assert.doesNotMatch(lotteryDialog?.textContent || '', /Yuan/)
    const cancelButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('Cancel')
    )
    assert.ok(cancelButton)
    await act(async () => {
      cancelButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })

    const historyButton = within(container).getByRole('button', {
      name: 'Lottery records',
    })
    fireEvent.click(historyButton)
    const recordsDialog = await within(document.body).findByRole('dialog', {
      name: 'Lottery records',
    })
    await within(recordsDialog).findByText('No lottery results yet')
    const allRecordsButton = [...recordsDialog.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('All records')
    )
    assert.ok(allRecordsButton)
    await act(async () => {
      allRecordsButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    assert.match(recordsDialog.textContent || '', /No lottery results yet/)
    assert.equal(
      recordsDialog.querySelector('[data-testid="lottery-records-skeleton"]'),
      null
    )
    await act(async () => {
      resolveAllRecords?.()
      await flushRequests()
    })
    assert.match(recordsDialog.textContent || '', /draw-user/)
    assert.match(recordsDialog.textContent || '', /ID: 27/)
    const resultTrigger = recordsDialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Result"]'
    )
    assert.equal(resultTrigger?.textContent?.trim(), 'All results')

    const userInput = recordsDialog.querySelector<HTMLInputElement>(
      '[data-testid="lottery-user-search"]'
    )
    assert.ok(userInput)
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLInputElement.prototype,
        'value'
      )?.set
      assert.ok(valueSetter)
      valueSetter.call(userInput, 'draw-user')
      userInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
    })
    const searchButton = [...recordsDialog.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('Search')
    )
    assert.ok(searchButton)
    await act(async () => {
      searchButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    assert.match(latestAdminUrl, /user=draw-user/)

    const reverseButton = [...recordsDialog.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('Reverse reward')
    )
    assert.ok(reverseButton)
    await act(async () => {
      reverseButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
    })
    const reasonInput = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Reason"]'
    )
    assert.ok(reasonInput)
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLTextAreaElement.prototype,
        'value'
      )?.set
      assert.ok(valueSetter)
      valueSetter.call(reasonInput, 'fraud review')
      reasonInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
    })
    const confirmButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('Confirm reversal')
    )
    assert.ok(confirmButton)
    await act(async () => {
      confirmButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    assert.equal(revokeRequested, true)

    const grantRecordsButton = [
      ...recordsDialog.querySelectorAll('button'),
    ].find((button) => button.textContent?.includes('Chance grant records'))
    assert.ok(grantRecordsButton)
    await act(async () => {
      grantRecordsButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    assert.match(recordsDialog.textContent || '', /Summer recharge/)
    assert.match(recordsDialog.textContent || '', /1\s*\/\s*2/)
    assert.match(recordsDialog.textContent || '', /Never expires/)
    assert.equal(
      recordsDialog
        .querySelector<HTMLButtonElement>('button[aria-label="Source"]')
        ?.textContent?.trim(),
      'All sources'
    )
    assert.equal(
      recordsDialog
        .querySelector<HTMLButtonElement>('button[aria-label="Status"]')
        ?.textContent?.trim(),
      'All statuses'
    )

    const manualGrantButton = [
      ...recordsDialog.querySelectorAll('button'),
    ].find((button) => button.textContent?.includes('Manual grant'))
    assert.ok(manualGrantButton)
    await act(async () => {
      manualGrantButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
    })
    const manualUserInput = document.querySelector<HTMLInputElement>(
      '#lottery-manual-grant-user'
    )
    const manualChancesInput = document.querySelector<HTMLInputElement>(
      '#lottery-manual-grant-chances'
    )
    const manualReasonInput = document.querySelector<HTMLTextAreaElement>(
      '#lottery-manual-grant-reason'
    )
    const linkRechargeCheckbox = document.querySelector<HTMLElement>(
      '#lottery-manual-grant-link-recharge'
    )
    assert.ok(manualUserInput)
    assert.ok(manualChancesInput)
    assert.ok(manualReasonInput)
    assert.ok(linkRechargeCheckbox)
    await act(async () => {
      linkRechargeCheckbox.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
    })
    const rechargeDateInput = document.querySelector<HTMLInputElement>(
      '#lottery-manual-grant-recharge-date'
    )
    assert.ok(rechargeDateInput)
    assert.equal(manualChancesInput.disabled, true)
    await act(async () => {
      const inputValueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLInputElement.prototype,
        'value'
      )?.set
      const textareaValueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLTextAreaElement.prototype,
        'value'
      )?.set
      assert.ok(inputValueSetter)
      assert.ok(textareaValueSetter)
      inputValueSetter.call(manualUserInput, 'draw-user')
      manualUserInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
      inputValueSetter.call(rechargeDateInput, '2026-09-03')
      rechargeDateInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
      textareaValueSetter.call(
        manualReasonInput,
        'repair missed recharge grant'
      )
      manualReasonInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
    })
    const grantButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Grant'
    )
    assert.ok(grantButton)
    await act(async () => {
      grantButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    const manualGrantBody = manualGrantBodies.at(-1)
    assert.ok(manualGrantBody)
    assert.equal(manualGrantBody.user, 'draw-user')
    assert.equal(manualGrantBody.chances, 2)
    assert.equal(manualGrantBody.reason, 'repair missed recharge grant')
    assert.equal(manualGrantBody.expires_at, 0)
    assert.equal(manualGrantBody.recharge_rule_id, dailyRechargeRule.id)
    assert.equal(manualGrantBody.recharge_date, '2026-09-03')
    assert.equal(typeof manualGrantBody.request_id, 'string')
    assert.ok(grantLoadCount >= 2)

    const grantUserInput = recordsDialog.querySelector<HTMLInputElement>(
      '[data-testid="lottery-grant-user-search"]'
    )
    assert.ok(grantUserInput)
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLInputElement.prototype,
        'value'
      )?.set
      assert.ok(valueSetter)
      valueSetter.call(grantUserInput, 'draw-user')
      grantUserInput.dispatchEvent(
        new domWindow.Event('input', { bubbles: true }) as unknown as Event
      )
    })
    const grantSearchButton = [
      ...recordsDialog.querySelectorAll('button'),
    ].find((button) => button.textContent?.includes('Search'))
    assert.ok(grantSearchButton)
    await act(async () => {
      grantSearchButton.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
        }) as unknown as MouseEvent
      )
      await flushRequests()
    })
    assert.match(latestGrantUrl, /user=draw-user/)

    await act(async () => root.unmount())
  })
})
