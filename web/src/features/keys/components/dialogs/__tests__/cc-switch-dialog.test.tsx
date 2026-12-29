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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  afterAll,
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { CCSwitchDialog } from '../cc-switch-dialog'

const initialSystemConfig = useSystemConfigStore.getState()
let queryClient: QueryClient

// jsdom does not implement the Web Animations API used by ScrollArea.
const animations = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getAnimations'
)
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  })
})
afterAll(() => {
  if (animations) {
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', animations)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
  }
})

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: Infinity },
    },
  })
})

afterEach(() => {
  queryClient.clear()
  useSystemConfigStore.setState(initialSystemConfig)
})

function renderDialog(
  models = ['gpt-5.4', 'claude-sonnet-4-6'],
  siteTitle = '测试站点',
  apiEndpoints: string[] = [],
  logo: string | null = '/site-logo.png',
  quota = { unlimited_quota: false, allow_user_quota_query: true },
  group = '',
  groupRouteConfig = ''
) {
  queryClient.setQueryData(STATUS_QUERY_KEY, {
    system_name: siteTitle,
    server_address: 'https://example.com',
    quota_per_unit: 500000,
    logo,
    api_info: apiEndpoints.map((url) => ({ url })),
  })
  queryClient.setQueryData(['api-key-models-ccswitch', 42], {
    success: true,
    data: models,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <CCSwitchDialog
        open
        onOpenChange={vi.fn()}
        token={{
          id: 42,
          ...quota,
          group,
          group_route_config: groupRouteConfig,
        }}
        tokenKey='test-only'
      />
    </QueryClientProvider>
  )
}

describe('CC Switch model selection', () => {
  it('imports a Magpie provider through its native link and offers its official download', async () => {
    renderDialog()
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'CC Switch' }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Magpie' })).toHaveAttribute(
      'aria-checked',
      'true'
    )

    expect(
      screen.getByRole('dialog', { name: 'Import to Magpie' })
    ).toBeVisible()
    expect(
      screen.queryByRole('radiogroup', { name: 'Application' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      '测试站点 Magpie'
    )
    expect(
      screen.getByRole('combobox', { name: 'Balance Query Address' })
    ).toHaveValue('https://example.com')
    expect(
      screen.getByRole('link', { name: 'Download Magpie' })
    ).toHaveAttribute(
      'href',
      'https://github.com/yetone/magpie-releases/releases/latest'
    )

    await user.click(screen.getByRole('combobox', { name: 'API Format' }))
    await user.click(screen.getByRole('option', { name: 'Gemini Native' }))
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))

    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.protocol).toBe('magpie:')
    expect(url.searchParams.get('gemini')).toBe('https://example.com/v1beta')
    expect(url.searchParams.get('key')).toBe('sk-test-only')
    expect(url.searchParams.get('balance')).toBe(
      'https://example.com/api/usage/token/'
    )
    expect(url.searchParams.get('balance_path')).toBe(
      'Account balance:$data.account.total_available/500000;Used:$data.user_quota.total_used/500000;API Key Quota:$data.total_available/500000;Used:$data.total_used/500000'
    )
    expect(url.searchParams.get('models')).toBe('gpt-5.4,claude-sonnet-4-6')
  })

  it('exports selected Magpie models and resets its protocol when returning to CC Switch', async () => {
    renderDialog()
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    const search = screen.getByRole('searchbox', {
      name: 'Search or add a model',
    })
    await user.type(search, 'gpt-image-2{Enter}')
    expect(
      screen.getByRole('button', { name: 'gpt-image-2', pressed: true })
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.searchParams.get('models')).toBe(
      'gpt-5.4,claude-sonnet-4-6,gpt-image-2'
    )

    await user.click(screen.getByRole('combobox', { name: 'API Format' }))
    await user.click(screen.getByRole('option', { name: 'Gemini Native' }))
    await user.click(screen.getByRole('radio', { name: 'CC Switch' }))
    expect(
      screen.getByRole('dialog', { name: 'Import to CC Switch' })
    ).toBeVisible()
    expect(
      screen.getByRole('combobox', { name: 'API Format' })
    ).toHaveTextContent('Anthropic Messages')
    expect(
      screen.getByRole('link', { name: 'Download CC Switch' })
    ).toHaveAttribute(
      'href',
      'https://github.com/farion1231/cc-switch/releases/latest'
    )
  })

  it('selects both model groups when the list arrives and exports only the chosen IDs', async () => {
    renderDialog([])
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    await act(async () => {
      queryClient.setQueryData(['api-key-models-ccswitch', 42], {
        success: true,
        data: [
          'gpt-6',
          'gpt-image-2.5-sunburst',
          'vision-chat',
          'google/gemini-2.5-flash-image',
          'gpt-6',
        ],
      })
    })
    const regular = within(
      await screen.findByRole('group', { name: 'General models' })
    )
    const images = within(screen.getByRole('group', { name: 'Image models' }))
    expect(
      regular.getByRole('button', { name: 'vision-chat', pressed: true })
    ).toBeVisible()
    expect(
      images.getByRole('button', {
        name: 'gpt-image-2.5-sunburst',
        pressed: true,
      })
    ).toBeVisible()
    expect(
      images.getByRole('button', {
        name: 'google/gemini-2.5-flash-image',
        pressed: true,
      })
    ).toBeVisible()
    await user.click(images.getByRole('button', { name: 'Deselect all' }))
    await user.click(regular.getByRole('button', { name: 'Deselect all' }))
    const submit = screen.getByRole('button', { name: 'Open Magpie' })
    expect(submit).toBeDisabled()
    await user.click(images.getByRole('button', { name: 'Select all' }))
    await user.click(
      images.getByRole('button', { name: 'google/gemini-2.5-flash-image' })
    )
    await user.click(regular.getByRole('button', { name: 'gpt-6' }))
    await user.click(submit)
    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.get('models')
    ).toBe('gpt-6,gpt-image-2.5-sunburst')
    await user.click(screen.getByRole('radio', { name: 'CC Switch' }))
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    expect(
      new URL(String(open.mock.calls[1][0])).searchParams.get('models')
    ).toBe(
      'gpt-6,gpt-image-2.5-sunburst,vision-chat,google/gemini-2.5-flash-image'
    )
  })

  it('uses discovery above the Magpie limit and prevents truncation of a custom subset', async () => {
    renderDialog(Array.from({ length: 202 }, (_, i) => `model-${i}`))
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    const submit = screen.getByRole('button', { name: 'Open Magpie' })
    await user.click(submit)
    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.has('models')
    ).toBe(false)
    await user.type(screen.getByRole('searchbox'), 'model-20')
    await user.click(screen.getByRole('button', { name: 'model-200' }))
    expect(submit).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'model-201' }))
    await user.click(submit)
    expect(
      new URL(String(open.mock.calls[1][0])).searchParams
        .get('models')
        ?.split(',')
    ).toHaveLength(200)
  })

  it('imports usage even for an unlimited key without account access', async () => {
    renderDialog([], 'Example', [], null, {
      unlimited_quota: true,
      allow_user_quota_query: false,
    })
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    expect(screen.getByText(/Enable “Allow querying user quota”/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('balance_path')).toBe(
      'API Key Quota (Unlimited) · Used:$data.total_used/data.quota_per_unit'
    )
  })

  it('uses the selected HTTPS endpoint and the account balance for an unlimited key', async () => {
    renderDialog(
      [],
      'Example',
      ['https://a.example.com/v1', 'https://b.example.com/v1beta'],
      null,
      {
        unlimited_quota: true,
        allow_user_quota_query: true,
      }
    )
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    await user.click(screen.getByRole('button', { name: 'API Endpoint' }))
    await user.click(screen.getByRole('option', { name: /b\.example\.com/ }))
    const address = screen.getByRole('combobox', {
      name: 'Balance Query Address',
    })
    expect(address).toHaveValue('https://b.example.com')
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('balance')).toBe('https://b.example.com/api/usage/token/')
    expect(params.get('balance_path')).toBe(
      'Account balance:$data.account.total_available/data.quota_per_unit;Used:$data.user_quota.total_used/data.quota_per_unit;API Key Quota (Unlimited) · Used:$data.total_used/data.quota_per_unit'
    )
  })

  it('lets Magpie use the HTTPS console for both queries and copy full fields for existing providers', async () => {
    renderDialog([], 'Example', ['https://relay.example.com/v1'])
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    await user.click(screen.getByRole('button', { name: 'API Endpoint' }))
    await user.click(
      screen.getByRole('option', { name: 'https://example.com' })
    )
    await user.click(screen.getByRole('button', { name: 'Copy balance field' }))
    expect(await navigator.clipboard.readText()).toContain(
      'data.total_granted/data.quota_per_unit'
    )
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('responses')).toBe('https://example.com/v1')
    expect(params.get('balance')).toBe('https://example.com/api/usage/token/')
    expect(params.get('balance_path')).toContain('data.user_quota.total_used')
  })

  it('keeps a separate Magpie balance host out of the link and leaves its settings available to copy', async () => {
    renderDialog([], 'Example', [
      'https://relay.example.com/v1',
      'https://alt.example.com/v1',
    ])
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    await user.click(
      screen.getByRole('button', { name: 'Balance Query Address' })
    )
    await user.click(
      screen.getByRole('option', { name: 'https://example.com' })
    )
    await user.click(screen.getByRole('button', { name: 'API Endpoint' }))
    await user.click(screen.getByRole('option', { name: /alt\.example\.com/ }))
    await user.click(screen.getByRole('button', { name: 'Open Magpie' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('responses')).toBe('https://alt.example.com/v1')
    expect(params.has('balance')).toBe(false)
    expect(params.has('balance_path')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Copy balance URL' }))
    expect(await navigator.clipboard.readText()).toBe(
      'https://example.com/api/usage/token/'
    )
    await user.click(screen.getByRole('button', { name: 'Copy balance field' }))
    const field = await navigator.clipboard.readText()
    expect(field).toContain('data.account.total_available')
    expect(field).toContain('data.user_quota.total_used')
    expect(field).toContain('data.total_granted')
    expect(field).toContain('data.total_used')
    expect(field).not.toContain('test-only')
  })

  it.each(['Claude Code', 'Claude Desktop'])(
    'imports Fable and optional backup endpoints for %s',
    async (app) => {
      const backup =
        'https://backup.example/gateway/very-long-endpoint-for-mobile-layout'
      renderDialog(['claude-fable-5-2'], 'Example', [
        'https://main.example/v1',
        `${backup}/v1`,
      ])
      const user = userEvent.setup()
      const open = vi.spyOn(window, 'open').mockReturnValue(null)
      await user.click(screen.getByRole('radio', { name: app }))
      await user.click(screen.getByRole('combobox', { name: 'Fable Model' }))
      await user.click(screen.getByRole('option', { name: 'claude-fable-5-2' }))
      await user.click(
        screen.getByRole('combobox', {
          name: 'Select backup endpoints (optional)',
        })
      )
      await user.click(screen.getByRole('option', { name: `${backup}/v1` }))
      await user.keyboard('{Escape}')
      const chip = screen
        .getByText(`${backup}/v1`)
        .closest('[data-slot="combobox-chip"]')
      expect(chip?.closest('[data-slot="field-group"]')).toHaveClass(
        '[&_[data-slot=combobox-chip]]:max-w-full'
      )
      expect(
        chip?.querySelector('[data-slot="combobox-chip-remove"]')
      ).toBeVisible()
      await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
      const params = new URL(String(open.mock.calls[0][0])).searchParams
      expect(params.get('fableModel')).toBe('claude-fable-5-2')
      expect(params.get('endpoint')).toBe(`https://main.example,${backup}`)
      expect(params.get('usageBaseUrl')).toBe('https://main.example')
    }
  )

  it('uses server classifications for chat, WorkBuddy and the Magpie image group', async () => {
    renderDialog([])
    const user = userEvent.setup()
    await act(async () => {
      queryClient.setQueryData(['api-key-models-ccswitch', 42], {
        success: true,
        data: [
          {
            id: 'custom-draw',
            kind: 'image',
            supported_endpoint_types: ['image-generation', 'openai'],
          },
          {
            id: 'gpt-image-chat',
            kind: 'chat',
            supported_endpoint_types: ['openai'],
          },
          {
            id: 'search-vector',
            kind: 'other',
            supported_endpoint_types: ['embeddings'],
          },
        ],
      })
    })
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    await user.click(screen.getByRole('combobox', { name: 'Primary Model' }))
    expect(screen.getByRole('option', { name: 'gpt-image-chat' })).toBeVisible()
    expect(screen.queryByRole('option', { name: 'custom-draw' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'search-vector' })).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('radio', { name: 'WorkBuddy' }))
    await user.click(screen.getByRole('combobox', { name: 'Primary Model' }))
    expect(screen.getByRole('option', { name: 'custom-draw' })).toBeVisible()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    const images = within(screen.getByRole('group', { name: 'Image models' }))
    expect(
      images.getByRole('button', { name: 'custom-draw', pressed: true })
    ).toBeVisible()
    expect(images.queryByRole('button', { name: 'gpt-image-chat' })).toBeNull()
  })

  it('defaults to the bundled Codex catalog and imports the short group name', async () => {
    renderDialog(
      ['gpt-6.1-sol'],
      '云棉 API',
      [],
      'https://yunmian.tech/icon',
      undefined,
      ' codex-pro '
    )
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    const sync = screen.getByRole('switch', {
      name: 'Sync available models with Codex',
    })
    expect(sync).not.toBeChecked()
    expect(screen.queryByRole('button', { name: 'Model options' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      '云棉 API · codex-pro'
    )
    await user.click(screen.getByRole('combobox', { name: 'Primary Model' }))
    await user.click(screen.getByRole('option', { name: 'gpt-6.1-sol' }))
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('name')).toBe('云棉 API · codex-pro')
    expect(params.get('model')).toBe('gpt-6.1-sol')
    expect(atob(params.get('config') ?? '')).not.toContain('model_catalog_url')
    expect(params.get('iconUrl')).toBe('https://yunmian.tech/loading-logo.jpg')
    await user.click(sync)
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(
      screen.getByRole('switch', { name: 'Sync available models with Codex' })
    ).not.toBeChecked()
  })

  it('uses the first active route for a compact name and preserves edits', async () => {
    renderDialog(
      [],
      '云棉 API',
      [],
      null,
      undefined,
      '',
      JSON.stringify([
        { group: 'disabled', priority: 3, enabled: false, cooldown_seconds: 0 },
        { group: 'backup', priority: 1, cooldown_seconds: 0 },
        {
          group: 'codex-very-long-group-pro',
          priority: 2,
          cooldown_seconds: 0,
        },
      ])
    )
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const input = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Name',
    })
    expect(input.value).toMatch(/^云棉 API · codex-.*…pro$/)
    expect(input.value.length).toBeLessThanOrEqual(24)
    await user.clear(input)
    await user.type(input, 'Development')
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.get('name')
    ).toBe('Development')
  })

  it('assigns Codex tool and speed preferences to individual models after opting in', async () => {
    renderDialog()
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    await user.click(screen.getByRole('combobox', { name: 'Primary Model' }))
    await user.click(screen.getByRole('option', { name: 'gpt-5.4' }))
    await user.click(
      screen.getByRole('switch', { name: 'Sync available models with Codex' })
    )
    await user.click(screen.getByRole('button', { name: 'Model options' }))
    const tools = screen.getByRole('combobox', { name: 'Tool mode' })
    expect(tools).toHaveTextContent('Default')
    await user.click(tools)
    expect(tools).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('dialog')).not.toContainElement(
      await screen.findByRole('listbox')
    )
    await user.click(
      await screen.findByRole('option', { name: 'Direct tool calls' })
    )
    expect(tools).toHaveTextContent('Direct tool calls')
    await user.click(screen.getByRole('switch', { name: 'Responses Lite' }))
    await user.click(screen.getByRole('combobox', { name: 'Model' }))
    await user.click(
      await screen.findByRole('option', { name: 'claude-sonnet-4-6' })
    )
    expect(tools).toHaveTextContent('Default')
    await user.click(screen.getByRole('switch', { name: 'Fast' }))
    const submit = screen.getByRole('button', { name: 'Open CC Switch' })
    await user.click(submit)
    const config = () =>
      atob(
        new URL(String(open.mock.calls.at(-1)?.[0])).searchParams.get(
          'config'
        ) ?? ''
      )
    expect(config()).toContain(
      'https://example.com/v1/codex/models?lite=gpt-5.4&direct=gpt-5.4&fast=claude-sonnet-4-6'
    )
    await user.click(screen.getByRole('button', { name: 'Copy settings' }))
    expect(await navigator.clipboard.readText()).toBe(
      'api_key_model_discovery = true'
    )
    await user.click(
      screen.getByRole('switch', { name: 'Sync available models with Codex' })
    )
    expect(screen.queryByText('Copy settings')).not.toBeInTheDocument()
    await user.click(submit)
    expect(config()).not.toContain('model_catalog_url')
  })

  it('requires valid Antigravity limits for aliases and keeps the primary model first', async () => {
    renderDialog(['gemini-4-neon', 'alias'])
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('radio', { name: 'Antigravity CLI' }))
    await user.click(screen.getByRole('combobox', { name: 'API Format' }))
    await user.click(
      screen.getByRole('option', { name: 'OpenAI Chat Completions' })
    )
    await user.click(screen.getByRole('combobox', { name: 'Primary Model' }))
    await user.click(screen.getByRole('option', { name: 'gemini-4-neon' }))
    await user.click(
      screen.getByRole('combobox', {
        name: 'Select or enter additional models',
      })
    )
    await user.click(screen.getByRole('option', { name: 'alias' }))
    await user.keyboard('{Escape}')
    const submit = screen.getByRole('button', { name: 'Open CC Switch' })
    expect(submit).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Model options' }))
    await user.click(screen.getByRole('combobox', { name: 'Model' }))
    await user.click(await screen.findByRole('option', { name: 'alias' }))
    await user.type(
      screen.getByRole('spinbutton', { name: 'Max output' }),
      '32000'
    )
    expect(submit).toBeDisabled()
    await user.type(
      screen.getByRole('spinbutton', { name: 'Context window' }),
      '64000'
    )
    await user.click(screen.getByRole('combobox', { name: 'Image input' }))
    await user.click(await screen.findByRole('option', { name: 'Disabled' }))
    await user.click(submit)
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(
      JSON.parse(atob(params.get('config') ?? '')).gateway.modelOptions.alias
    ).toEqual({
      maxTokens: 64000,
      maxOutputTokens: 32000,
      supportsImages: false,
    })
  })

  it('uses a searchable application picker on small screens and hides it for Magpie', async () => {
    const matchMedia = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === '(max-width: 767px)',
    }))
    renderDialog()
    const user = userEvent.setup()
    expect(screen.queryByRole('radiogroup', { name: 'Application' })).toBeNull()
    const picker = screen.getByRole('combobox', { name: 'Application' })
    await user.type(picker, 'codex')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await user.keyboard('{ArrowDown}{Enter}')
    expect(picker).toHaveValue('Codex')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      '测试站点 Codex'
    )
    await user.click(screen.getByRole('radio', { name: 'Magpie' }))
    expect(screen.queryByRole('combobox', { name: 'Application' })).toBeNull()
  })

  it('offers all applications and supports keyboard selection', async () => {
    renderDialog()
    const user = userEvent.setup()
    const applications = screen.getByRole('radiogroup', { name: 'Application' })
    expect(within(applications).getAllByRole('radio')).toHaveLength(17)
    const body = screen
      .getByRole('dialog')
      .querySelector('[data-slot="dialog-body"]')
    expect(applications.closest('[data-slot="scroll-area"]')).toHaveClass(
      'overflow-clip'
    )
    expect(body).toContainElement(applications)
    expect(body).not.toContainElement(
      screen.getByRole('radio', { name: 'Magpie' })
    )
    expect(body).not.toContainElement(
      screen.getByRole('button', { name: 'Open CC Switch' })
    )
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    await user.keyboard('{ArrowDown}')
    expect(
      screen.getByRole('radio', { name: 'Claude Desktop' })
    ).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      '测试站点 Claude Desktop'
    )
  })

  it('follows the API endpoint for balance queries until a separate address is selected', async () => {
    renderDialog([], 'Example', [
      'https://api-a.example.com/v1',
      'https://api-b.example.com/v1beta',
    ])
    const user = userEvent.setup()
    const balance = screen.getByRole('combobox', {
      name: 'Balance Query Address',
    })
    expect(balance).toHaveValue('https://api-a.example.com')
    await user.click(screen.getByRole('button', { name: 'API Endpoint' }))
    await user.click(screen.getByRole('option', { name: /api-b.example.com/ }))
    expect(balance).toHaveValue('https://api-b.example.com')

    await user.click(
      screen.getByRole('button', { name: 'Balance Query Address' })
    )
    await user.click(
      screen.getByRole('option', { name: 'https://example.com' })
    )
    await user.click(screen.getByRole('button', { name: 'API Endpoint' }))
    await user.click(screen.getByRole('option', { name: /api-a.example.com/ }))
    expect(balance).toHaveValue('https://example.com')

    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('endpoint')).toBe('https://api-a.example.com')
    expect(params.get('usageBaseUrl')).toBe('https://example.com')
  })

  it('uses the site title and selected app type as the imported provider name', async () => {
    renderDialog()
    const user = userEvent.setup()
    const input = screen.getByRole('textbox', { name: 'Name' })
    expect(input).toHaveValue('测试站点 Claude Code')

    for (const app of [
      'Codex',
      'GitHub Copilot CLI',
      'Claude Desktop',
      'Gemini CLI',
      'Antigravity CLI',
      'Grok Build',
      'OpenCode',
      'OpenClaw',
      'Hermes',
      'Pi',
      'MiniMax Code',
      'Kimi Code',
      'DeepSeek Harness',
      'Oh My Pi',
      'WorkBuddy',
      'ZCode',
      'Claude Code',
    ]) {
      await user.click(screen.getByRole('radio', { name: app }))
      expect(input).toHaveValue(`测试站点 ${app}`)
    }

    await user.type(
      screen.getByRole('combobox', { name: 'Primary Model' }),
      'claude-sonnet-4-6'
    )
    await user.click(screen.getByRole('option', { name: 'claude-sonnet-4-6' }))
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    expect(open).toHaveBeenCalledOnce()
    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.get('name')
    ).toBe('测试站点 Claude Code')
    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.get('iconUrl')
    ).toBe('https://example.com/site-logo.png')
  })

  it('imports the configured site logo when the status response omits it', async () => {
    useSystemConfigStore.getState().setConfig({ logo: '/configured-logo.png' })
    renderDialog([], 'Example', [], null)
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))

    expect(
      new URL(String(open.mock.calls[0][0])).searchParams.get('iconUrl')
    ).toBe('https://example.com/configured-logo.png')
  })

  it('uses the default site title when the configured title is blank', () => {
    renderDialog([], '   ')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'New API Claude Code'
    )
  })

  it.each(['Claude Code', 'Codex', 'Gemini CLI'])(
    'opens %s models outside the clipping dialog and keeps the dialog open after selection',
    async (app) => {
      renderDialog()
      const user = userEvent.setup()
      await user.click(screen.getByRole('radio', { name: app }))
      const input = screen.getByRole('combobox', { name: 'Primary Model' })

      await user.click(input)

      expect(input).toHaveAttribute('aria-expanded', 'true')
      const list = await screen.findByRole('listbox')
      const dialog = screen.getByRole('dialog', { name: 'Import to CC Switch' })
      // The dialog is translated and clips overflow. Its popup must escape
      // that containing block to remain aligned and fully visible.
      expect(dialog).not.toContainElement(list)
      await user.click(screen.getByRole('option', { name: 'gpt-5.4' }))
      await waitFor(() => expect(input).toHaveValue('gpt-5.4'))
      expect(input).toHaveAttribute('aria-expanded', 'false')
      expect(dialog).toBeVisible()
    }
  )

  it('filters model names and supports keyboard selection and Escape without closing the dialog', async () => {
    renderDialog()
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    const input = screen.getByRole('combobox', { name: 'Primary Model' })
    await user.click(input)
    await user.type(input, 'sonnet')

    expect(
      screen.queryByRole('option', { name: 'gpt-5.4' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'claude-sonnet-4-6' })
    ).toBeVisible()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(input).toHaveValue('claude-sonnet-4-6'))
    await user.click(input)
    await user.keyboard('{Escape}')

    expect(input).toHaveValue('claude-sonnet-4-6')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('dialog')).toBeVisible()
  })

  it('shows an empty result when no models are available and updates an open dropdown when models arrive', async () => {
    renderDialog([])
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    const input = screen.getByRole('combobox', { name: 'Primary Model' })
    await user.click(screen.getByRole('button', { name: 'Primary Model' }))

    expect(await screen.findByText('No models found')).toBeVisible()
    await act(async () => {
      queryClient.setQueryData(['api-key-models-ccswitch', 42], {
        success: true,
        data: ['gpt-5.4'],
      })
    })
    await user.click(await screen.findByRole('option', { name: 'gpt-5.4' }))
    await waitFor(() => expect(input).toHaveValue('gpt-5.4'))
  })

  it('lets users edit the provider name without opening a model dropdown', async () => {
    renderDialog()
    const user = userEvent.setup()
    const input = screen.getByRole('textbox', { name: 'Name' })

    await user.clear(input)
    await user.type(input, 'Development')

    expect(input).toHaveValue('Development')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it.each(['Claude Code', 'Claude Desktop'])(
    'imports %s with the client model defaults when models are blank',
    async (app) => {
      renderDialog([])
      const user = userEvent.setup()
      await user.click(screen.getByRole('radio', { name: app }))
      const open = vi.spyOn(window, 'open').mockReturnValue(null)
      await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
      expect(open).toHaveBeenCalledOnce()
      const params = new URL(String(open.mock.calls[0][0])).searchParams
      expect(params.get('app')).toBe(
        app === 'Claude Code' ? 'claude' : 'claude-desktop'
      )
      expect(params.get('model')).toBeNull()
      expect(params.get('apiFormat')).toBe('anthropic')
      expect(params.get('endpoint')).toBe('https://example.com')
    }
  )

  it('requires a model for Claude Desktop when using Responses and resets the format on app change', async () => {
    renderDialog([])
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: 'Claude Desktop' }))
    await user.click(screen.getByRole('combobox', { name: 'API Format' }))
    await user.click(screen.getByRole('option', { name: 'OpenAI Responses' }))
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    expect(open).not.toHaveBeenCalled()
    await user.type(
      screen.getByRole('combobox', { name: 'Primary Model' }),
      'gpt-5.4'
    )
    await user.keyboard('{Escape}')
    await user.click(
      await screen.findByRole('button', { name: 'Open CC Switch' })
    )
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('apiFormat')).toBe('openai_responses')
    expect(params.get('endpoint')).toBe('https://example.com/v1')

    await user.click(screen.getByRole('radio', { name: 'Gemini CLI' }))
    expect(
      screen.getByRole('combobox', { name: 'API Format' })
    ).toHaveTextContent('Gemini Native')
    await user.click(screen.getByRole('combobox', { name: 'API Format' }))
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  it('imports selected and custom Copilot models and clears them when switching apps', async () => {
    renderDialog()
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: 'GitHub Copilot CLI' }))
    await user.type(
      screen.getByRole('combobox', { name: 'Primary Model' }),
      'gpt-5.4'
    )
    await user.click(screen.getByRole('option', { name: 'gpt-5.4' }))
    const additional = screen.getByRole('combobox', {
      name: 'Select or enter additional models',
    })
    await user.click(additional)
    await user.click(screen.getByRole('option', { name: 'claude-sonnet-4-6' }))
    await user.type(additional, 'custom-model,')
    await user.keyboard('{Escape}')
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await user.click(screen.getByRole('button', { name: 'Open CC Switch' }))
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(JSON.parse(atob(params.get('config') ?? '')).models).toEqual([
      { id: 'gpt-5.4' },
      { id: 'claude-sonnet-4-6' },
      { id: 'custom-model' },
    ])
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(
      screen.queryByRole('combobox', {
        name: 'Select or enter additional models',
      })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'GitHub Copilot CLI' }))
    expect(screen.queryByText('custom-model')).not.toBeInTheDocument()
  })
})
