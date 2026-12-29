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
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { ApiKey } from '../../types'

const { createInstance } = await import('i18next')
const { I18nextProvider, initReactI18next } = await import('react-i18next')
const { QueryClient, QueryClientProvider } =
  await import('@tanstack/react-query')
const { default: userEvent } = await import('@testing-library/user-event')
const { api } = await import('@/lib/api')
const { ApiKeysProvider } = await import('../api-keys-provider')
const { ApiKeysMutateDialog } = await import('../api-keys-mutate-dialog')

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: { en: { translation: {} } },
})

type ApiMethod = (url: string, data?: unknown) => Promise<{ data: unknown }>
type MockableApi = {
  get: ApiMethod
  post: ApiMethod
  put: ApiMethod
}
type RenderedDialog = {
  queryClient: InstanceType<typeof QueryClient>
}

const apiClient = api as unknown as MockableApi
const originalGet = apiClient.get
const originalPost = apiClient.post
const originalPut = apiClient.put
let renderedDialog: RenderedDialog | null = null

function installApiFixtures(
  createdPayloads: Array<Record<string, unknown>>,
  smartRoutingTemplates = true
) {
  apiClient.get = async (url) => {
    switch (url) {
      case '/api/status':
        return { data: { data: { default_use_auto_group: true } } }
      case '/api/token/group-metrics':
        return {
          data: {
            success: true,
            data: {
              groups: [
                {
                  group: 'vip',
                  success_rate: 98.76,
                  recent_success_series: [
                    { ts: 3600, success_rate: 0 },
                    { ts: 7200, success_rate: 100 },
                  ],
                },
              ],
            },
          },
        }
      case '/api/user/models':
        return { data: { success: true, data: [] } }
      case '/api/user/self/groups':
        return {
          data: {
            success: true,
            data: {
              auto: { desc: 'Automatic routing', ratio: 'auto' },
              default: { desc: 'Standard access', ratio: 1 },
              vip: { desc: 'Priority access', ratio: 2 },
            },
          },
        }
      case '/api/token/auto-groups':
        return {
          data: {
            success: true,
            data: { groups: ['vip', 'default'], max_count: 3 },
          },
        }
      case '/api/token/smart-routing-templates':
        return {
          data: {
            success: true,
            data: smartRoutingTemplates
              ? [
                  {
                    id: 'claude',
                    name: 'Claude',
                    description: 'Claude routing',
                    enabled: true,
                    group_routes: [
                      {
                        group: 'vip',
                        priority: 2,
                        cooldown_seconds: 60,
                        enabled: true,
                      },
                      {
                        group: 'default',
                        priority: 1,
                        cooldown_seconds: 120,
                        enabled: true,
                      },
                    ],
                    group_route_sticky: true,
                  },
                ]
              : [],
          },
        }
      default:
        throw new Error(`Unexpected GET ${url}`)
    }
  }
  apiClient.post = async (url, data) => {
    expect(url).toBe('/api/token/')
    expect(data && typeof data === 'object').toBeTruthy()
    createdPayloads.push(data as Record<string, unknown>)
    return { data: { success: true, data: {} } }
  }
}

async function renderCreateDialog(
  smartRoutingTemplates = true,
  currentRow?: ApiKey
): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const freshAt = Date.now() + 60_000
  queryClient.setQueryData(
    ['status'],
    { default_use_auto_group: true },
    { updatedAt: freshAt }
  )
  if (smartRoutingTemplates) {
    queryClient.setQueryData(
      ['token-smart-routing-templates'],
      {
        success: true,
        data: [
          {
            id: 'claude',
            name: 'Claude',
            description: 'Claude routing',
            enabled: true,
            group_routes: [
              {
                group: 'vip',
                priority: 2,
                cooldown_seconds: 60,
                enabled: true,
              },
              {
                group: 'default',
                priority: 1,
                cooldown_seconds: 120,
                enabled: true,
              },
            ],
            group_route_sticky: true,
          },
        ],
      },
      { updatedAt: freshAt }
    )
  }
  queryClient.setQueryData(
    ['user-models'],
    { success: true, data: [] },
    { updatedAt: freshAt }
  )
  queryClient.setQueryData(
    ['user-groups'],
    {
      success: true,
      data: {
        auto: { desc: 'Automatic routing', ratio: 'auto' },
        default: { desc: 'Standard access', ratio: 1 },
        vip: { desc: 'Priority access', ratio: 2 },
      },
    },
    { updatedAt: freshAt }
  )
  queryClient.setQueryData(
    ['token-auto-groups'],
    {
      success: true,
      data: { groups: ['vip', 'default'], max_count: 3 },
    },
    { updatedAt: freshAt }
  )
  renderedDialog = { queryClient }

  render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <ApiKeysProvider>
          <ApiKeysMutateDialog
            open
            currentRow={currentRow}
            onOpenChange={() => undefined}
          />
        </ApiKeysProvider>
      </I18nextProvider>
    </QueryClientProvider>
  )
  await waitFor(
    () => {
      const saveButton = findButton('Save changes', false)
      expect(saveButton).toBeEnabled()
    },
    { timeout: 1500 }
  )
}

function findButton(text: string, required: true): HTMLButtonElement
function findButton(text: string, required: false): HTMLButtonElement | null
function findButton(text: string, required = true): HTMLButtonElement | null {
  const button = screen
    .queryAllByRole<HTMLButtonElement>('button')
    .find((candidate) => candidate.textContent?.includes(text))
  if (required && !button) {
    throw new Error(`Expected button containing "${text}"`)
  }
  return button ?? null
}

function getControlByLabel(labelText: 'Name' | 'Quantity'): HTMLInputElement
function getControlByLabel(labelText: 'Group'): HTMLElement
function getControlByLabel(labelText: 'Auto group order'): HTMLElement
function getControlByLabel(labelText: string): HTMLElement {
  const label = [...document.querySelectorAll<HTMLLabelElement>('label')].find(
    (candidate) => candidate.textContent?.trim() === labelText
  )
  if (!label) {
    throw new Error(`Expected label "${labelText}"`)
  }

  const control =
    label.control ??
    label
      .closest('[data-slot="form-item"]')
      ?.querySelector<HTMLElement>(
        '[data-slot="form-control"], input, textarea, button[role="combobox"], [role="group"]'
      )
  if (!control) {
    throw new Error(`Expected control for label "${labelText}"`)
  }
  return control
}

function changeInput(input: HTMLInputElement, value: string): void {
  fireEvent.input(input, { target: { value } })
}

function selectComboboxOption(
  trigger: HTMLButtonElement,
  optionDescription: string
): void {
  fireEvent.click(trigger)
  const option = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="popover-content"] [data-slot="command-item"]'
    ),
  ].find((candidate) => candidate.textContent?.includes(optionDescription))
  if (!option) {
    throw new Error(`Expected option containing "${optionDescription}"`)
  }
  fireEvent.click(option)
}

afterEach(() => {
  apiClient.get = originalGet
  apiClient.post = originalPost
  apiClient.put = originalPut
  localStorage.clear()
  if (renderedDialog) {
    renderedDialog.queryClient.clear()
    renderedDialog = null
  }
})

describe('API keys mutate dialog Auto group integration', () => {
  test('keeps desktop panels independently scrollable and places creation quantity next to the name', async () => {
    installApiFixtures([], false)
    await renderCreateDialog(false)
    const dialog = screen.getByRole('dialog', { name: 'Create API Key' })
    expect(dialog).toHaveClass('overflow-hidden')
    const routing = dialog.querySelector('[data-slot="key-routing-panel"]')
    const settings = dialog.querySelector('[data-slot="key-settings-panel"]')
    expect(routing).toHaveClass('min-h-0', 'lg:overflow-y-auto')
    expect(settings).toHaveClass('min-h-0', 'lg:overflow-y-auto')
    expect(settings).toHaveClass('lg:border-s', 'divide-y')
    expect(screen.getByText('Group', { selector: 'label' })).toHaveClass(
      'sr-only'
    )
    expect(dialog.querySelector('[data-slot="dialog-footer"]')).toHaveClass(
      'grid-cols-2',
      'sm:flex'
    )
    const name = screen.getByRole('textbox', { name: 'Name' })
    const quantity = screen.getByRole('spinbutton', { name: 'Quantity' })
    const nameRow = name.closest('[data-slot="form-item"]')?.parentElement
    expect(nameRow).toContainElement(quantity)
    expect(nameRow).toHaveClass('grid')
    expect(screen.getByRole('group', { name: 'Group' })).toHaveClass(
      'min-h-0',
      'lg:flex-1'
    )
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
  })

  test('shows real per-group status and keeps key creation available if metrics cannot load', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    const fixtureGet = apiClient.get
    await renderCreateDialog(false)
    const vip = screen.getByRole('option', { name: /Priority access/ })
    await waitFor(() => expect(vip).toHaveTextContent('98.76%'))
    expect(
      within(vip).getByRole('img', { name: 'Success rate' }).children
    ).toHaveLength(2)
    const ordinary = screen.getByRole('option', { name: /Standard access/ })
    expect(
      within(ordinary).getByRole('img', {
        name: 'No performance data available',
      })
    ).toHaveTextContent('No data')
    apiClient.get = async (url, data) => {
      if (url === '/api/token/group-metrics') {
        throw new Error('Metrics unavailable')
      }
      return fixtureGet(url, data)
    }
    await renderedDialog?.queryClient.invalidateQueries({
      queryKey: ['token-group-metrics'],
    })
    expect(findButton('Save changes', true)).toBeEnabled()
    changeInput(getControlByLabel('Name'), 'metrics-fallback')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]?.group).toBe('auto')
  })

  test('reverts a concrete group to Follow user group without auto routing', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    await renderCreateDialog(false)
    fireEvent.click(screen.getByRole('option', { name: /Priority access/ }))
    expect(screen.getByRole('status')).toHaveTextContent('vip')
    fireEvent.click(screen.getByRole('option', { name: /Follow user group/ }))
    expect(screen.getByRole('status')).toHaveTextContent('Follow user group')
    changeInput(getControlByLabel('Name'), 'inherit')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]).toMatchObject({
      group: '',
      follow_user_group: true,
      cross_group_retry: false,
    })
  })

  test('inherits the root Auto order and sends an empty override for every batch-created key', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    await renderCreateDialog(false)

    expect(screen.getByRole('dialog', { name: 'Create API Key' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('auto')
    expect(
      document.body.textContent?.includes(
        'Using the complete global Auto order (2 groups)'
      )
    ).toBe(true)
    expect(
      [
        ...document.querySelectorAll('[data-slot="global-auto-order-name"]'),
      ].map((item) => item.textContent)
    ).toEqual(['vip', 'default'])
    expect(findButton('Restore global Auto', true).disabled).toBe(true)

    changeInput(getControlByLabel('Name'), 'batch')
    changeInput(getControlByLabel('Quantity'), '2')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(2))

    expect(createdPayloads.length).toBe(2)
    expect(createdPayloads[0]?.name).toBe('batch')
    for (const payload of createdPayloads) {
      expect(payload.group).toBe('auto')
      expect(payload.auto_groups).toEqual([])
      expect(payload.cross_group_retry).toBe(true)
    }
  })

  test('preserves an unsaved custom order and mode after Auto to ordinary to Auto changes', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    await renderCreateDialog(false)

    const autoOrderControl = getControlByLabel('Auto group order')
    const addGroupTrigger = autoOrderControl.querySelector<HTMLButtonElement>(
      'button[role="combobox"]'
    )
    if (!addGroupTrigger) {
      throw new Error('Expected Auto group order combobox')
    }
    selectComboboxOption(addGroupTrigger, 'Priority access')

    expect(
      document.querySelector('button[aria-label="Remove vip"]')
    ).toBeTruthy()
    expect(document.body.textContent?.includes('1 / 3 groups selected')).toBe(
      true
    )
    expect(findButton('Restore global Auto', true).disabled).toBe(false)

    fireEvent.click(screen.getByRole('option', { name: /Standard access/ }))
    expect(document.querySelector('button[aria-label="Remove vip"]')).toBe(null)
    fireEvent.click(screen.getByRole('option', { name: /Automatic routing/ }))

    expect(
      document.querySelector('button[aria-label="Remove vip"]')
    ).toBeTruthy()
    expect(document.body.textContent?.includes('1 / 3 groups selected')).toBe(
      true
    )
    expect(findButton('Restore global Auto', true).disabled).toBe(false)

    changeInput(getControlByLabel('Name'), 'custom')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]?.auto_groups).toEqual(['vip'])
  })
})

describe('API keys mutate dialog routing mode', () => {
  test('aligns routing modes to the right on desktop and centers each label', async () => {
    installApiFixtures([], false)
    await renderCreateDialog(false)

    const modes = screen.getByRole('radiogroup', { name: 'Routing mode' })
    const row = modes.closest('.flex')
    expect(row).toContainElement(
      screen.getByRole('heading', { name: 'Group Routing' })
    )
    expect(row).toHaveClass('flex-col', 'sm:flex-row', 'sm:justify-between')
    expect(modes).toHaveClass('grid-cols-2', 'sm:w-auto')
    expect(screen.getByText('Routing mode')).toHaveClass('sr-only')
    for (const option of within(modes).getAllByRole('radio')) {
      expect(option).toHaveClass('sr-only', 'absolute!')
      expect(option.closest('label')).toHaveClass('justify-center')
    }
  })

  test('applies a smart routing template before creating an API key', async () => {
    const user = userEvent.setup()
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads)
    await renderCreateDialog()

    const templateTrigger = screen.getByRole('combobox', {
      name: 'Routing template',
    })
    await waitFor(() => expect(templateTrigger).toHaveTextContent('Claude'))
    expect(screen.getByRole('radio', { name: 'Use template' })).toBeChecked()
    expect(
      screen.getByRole('radiogroup', { name: 'Routing mode' })
    ).toHaveClass('grid-cols-3')
    expect(screen.queryByText('Group routing rules')).not.toBeInTheDocument()
    const preview = screen.getByRole('region', {
      name: 'Template configuration',
    })
    const routes = within(preview).getByRole('table', {
      name: 'Group routing rules',
    })
    expect(routes).toHaveClass('table-fixed')
    const rows = within(routes).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(
      within(rows[1])
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    ).toEqual(['vip2x', '2', '60'])
    expect(
      within(rows[2])
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    ).toEqual(['default1x', '1', '120'])
    expect(within(preview).getByText('All models')).toBeVisible()

    await user.click(templateTrigger)
    expect(
      screen.queryByRole('option', { name: 'Custom routing' })
    ).not.toBeInTheDocument()
    const claudeOption = screen.getByRole('option', { name: 'Claude' })
    await user.click(claudeOption)

    await waitFor(() => expect(templateTrigger).toHaveTextContent('Claude'))
    expect(screen.queryByText('Group routing rules')).not.toBeInTheDocument()
    expect(
      document.querySelectorAll(
        'button[aria-label="Remove group routing rule"]'
      )
    ).toHaveLength(0)

    expect(screen.getByRole('radio', { name: 'Single group' })).toBeEnabled()
    changeInput(getControlByLabel('Name'), 'templated')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))

    expect(createdPayloads[0]?.routing_template_id).toBe('claude')
    expect(createdPayloads[0]?.group).toBe('')
    expect(createdPayloads[0]?.group_route_sticky).toBe(true)
    expect(JSON.parse(String(createdPayloads[0]?.group_route_config))).toEqual([
      {
        group: 'vip',
        priority: 2,
        cooldown_seconds: 60,
        enabled: true,
      },
      {
        group: 'default',
        priority: 1,
        cooldown_seconds: 120,
        enabled: true,
      },
    ])
  })

  test('custom routing detaches the template and enables independent route editing', async () => {
    const user = userEvent.setup()
    const payloads: Array<Record<string, unknown>> = []
    installApiFixtures(payloads)
    await renderCreateDialog()
    const template = screen.getByRole('combobox', { name: 'Routing template' })
    await waitFor(() => expect(template).toHaveTextContent('Claude'))
    expect(screen.getByRole('radio', { name: 'Single group' })).toBeEnabled()
    await user.click(screen.getByRole('radio', { name: 'Single group' }))
    expect(
      screen.queryByRole('combobox', { name: 'Routing template' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Template configuration' })
    ).not.toBeInTheDocument()
    changeInput(getControlByLabel('Name'), 'independent')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(payloads).toHaveLength(1))
    expect(payloads[0]?.routing_template_id).toBe('')
    expect(payloads[0]?.group_route_config).toBe('')
  })

  test('keyboard navigation switches routing modes and reattaches a selected template', async () => {
    const user = userEvent.setup()
    installApiFixtures([])
    await renderCreateDialog()
    const template = screen.getByRole('radio', { name: 'Use template' })
    await waitFor(() => expect(template).toBeChecked())
    template.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Single group' })).toBeChecked()
    expect(
      screen.queryByRole('region', { name: 'Template configuration' })
    ).not.toBeInTheDocument()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Group routing' })).toBeChecked()
    expect(
      screen.getAllByRole('button', { name: 'Remove group routing rule' })
    ).toHaveLength(2)
    await user.click(template)
    expect(
      await screen.findByRole('combobox', { name: 'Routing template' })
    ).toHaveTextContent('Claude')
    expect(
      screen.getByRole('region', { name: 'Template configuration' })
    ).toHaveTextContent('All models')
    await user.click(screen.getByRole('button', { name: /Advanced Settings/ }))
    expect(
      screen.queryByRole('combobox', {
        name: 'Select models (empty for allow all)',
      })
    ).not.toBeInTheDocument()
  })

  test.each([true, false])(
    'editing a key preserves its stored template link when availability is %s',
    async (available) => {
      const user = userEvent.setup()
      installApiFixtures([], available)
      const key: ApiKey = {
        id: 9,
        name: 'linked key',
        key: '',
        status: 1,
        remain_quota: 100,
        used_quota: 0,
        unlimited_quota: true,
        expired_time: -1,
        created_time: 1,
        accessed_time: 1,
        group: '',
        auto_groups: null,
        cross_group_retry: false,
        group_route_config: JSON.stringify([
          { group: 'default', priority: 1, cooldown_seconds: 60 },
        ]),
        group_route_sticky: false,
        model_limits_enabled: true,
        model_limits: 'model-current',
        allow_ips: '',
        allow_user_quota_query: true,
        routing_template_id: 'claude',
        routing_template_available: available,
      }
      const fixtureGet = apiClient.get
      apiClient.get = async (url) =>
        url === '/api/token/9'
          ? { data: { success: true, data: key } }
          : fixtureGet(url)
      const put = vi
        .spyOn(api, 'put')
        .mockResolvedValue({ data: { success: true } })
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      renderedDialog = { queryClient }
      render(
        <QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={i18n}>
            <ApiKeysProvider>
              <ApiKeysMutateDialog
                open
                currentRow={key}
                onOpenChange={() => undefined}
              />
            </ApiKeysProvider>
          </I18nextProvider>
        </QueryClientProvider>
      )
      await screen.findByRole('combobox', {
        name: 'Routing template',
      })
      await waitFor(() =>
        expect(
          screen.getByRole('radio', { name: 'Use template' })
        ).toBeChecked()
      )
      if (!available) {
        expect(screen.getByRole('status')).toHaveTextContent(
          'Routing template is unavailable'
        )
        await user.click(screen.getByRole('radio', { name: 'Group routing' }))
      }
      changeInput(getControlByLabel('Name'), 'renamed linked key')
      fireEvent.click(findButton('Save changes', true))
      await waitFor(() => expect(put).toHaveBeenCalled())
      expect(put.mock.calls[0]?.[1]).toMatchObject({
        id: 9,
        routing_template_id: available ? 'claude' : '',
      })
    }
  )

  test('choosing another template updates its summary and submitted model limits', async () => {
    const user = userEvent.setup()
    const payloads: Array<Record<string, unknown>> = []
    installApiFixtures(payloads)
    await renderCreateDialog()
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Use template' })).toBeChecked()
    )
    act(() => {
      const client = renderedDialog?.queryClient
      if (!client) throw new Error('Expected an initialized key dialog')
      const data = client.getQueryData<{ success: boolean; data: unknown[] }>([
        'token-smart-routing-templates',
      ])
      if (!data) throw new Error('Expected loaded routing templates')
      client.setQueryData(['token-smart-routing-templates'], {
        ...data,
        data: [
          ...data.data,
          {
            id: 'custom-models',
            name: 'Restricted models',
            enabled: true,
            group_routes: [
              {
                group: 'default',
                priority: 1,
                cooldown_seconds: 60,
                enabled: true,
              },
            ],
            group_route_sticky: false,
            model_limits: ['model-a'],
          },
        ],
      })
    })
    await user.click(screen.getByRole('combobox', { name: 'Routing template' }))
    await user.click(screen.getByRole('option', { name: 'Restricted models' }))
    const summary = screen.getByRole('region', {
      name: 'Template configuration',
    })
    expect(summary).toHaveTextContent('model-a')
    expect(summary).not.toHaveTextContent('vip')
    changeInput(getControlByLabel('Name'), 'restricted key')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(payloads).toHaveLength(1))
    expect(payloads[0]).toMatchObject({
      routing_template_id: 'custom-models',
      model_limits: 'model-a',
      model_limits_enabled: true,
    })
  })

  test('disables press scaling on the advanced settings trigger', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    await renderCreateDialog(false)

    const advancedTrigger = findButton('Advanced Settings', true)
    expect(advancedTrigger).toHaveAttribute('data-press-animation', 'none')
    expect(advancedTrigger).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(advancedTrigger)
    expect(advancedTrigger).toHaveAttribute('aria-expanded', 'true')
  })

  test('switches between single-group and group-routing cards', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads, false)
    await renderCreateDialog(false)

    const modeCards = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ]
    expect(modeCards).toHaveLength(2)
    const [singleGroupCard, groupRoutingCard] = modeCards
    if (!singleGroupCard || !groupRoutingCard) {
      throw new Error('Expected single-group and group-routing cards')
    }
    expect(singleGroupCard).toHaveAttribute('aria-checked', 'true')
    expect(groupRoutingCard).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(groupRoutingCard)
    expect(singleGroupCard).toHaveAttribute('aria-checked', 'false')
    expect(groupRoutingCard).toHaveAttribute('aria-checked', 'true')
    expect(document.body).toHaveTextContent('Group routing rules')
    expect(
      document.querySelectorAll(
        'button[aria-label="Remove group routing rule"]'
      )
    ).toHaveLength(1)

    fireEvent.click(singleGroupCard)
    expect(singleGroupCard).toHaveAttribute('aria-checked', 'true')
    expect(groupRoutingCard).toHaveAttribute('aria-checked', 'false')
    expect(getControlByLabel('Group')).toBeInTheDocument()
  })
})

describe('API key expiry across editing sessions', () => {
  test.each(['close', 'save'] as const)(
    'keeps an uncached key non-expiring after %s of a key with an expiry',
    async (finish) => {
      installApiFixtures([])
      const first: ApiKey = {
        id: 1,
        name: 'expiring',
        key: '',
        status: 1,
        remain_quota: 0,
        used_quota: 0,
        unlimited_quota: true,
        expired_time: 2000000000,
        created_time: 1,
        accessed_time: 0,
        group: '',
        auto_groups: [],
        cross_group_retry: false,
        group_route_config: JSON.stringify([
          { group: 'vip', priority: 2, cooldown_seconds: 60, enabled: true },
          {
            group: 'default',
            priority: 1,
            cooldown_seconds: 120,
            enabled: true,
          },
        ]),
        group_route_sticky: true,
        model_limits_enabled: false,
        model_limits: '',
        allow_ips: '',
        allow_user_quota_query: true,
      }
      const second = {
        ...first,
        id: 2,
        name: 'non-expiring',
        expired_time: -1,
        group: 'default',
        group_route_config: '',
        group_route_sticky: false,
      }
      let resolveDetail!: (value: { data: unknown }) => void
      const detail = new Promise<{ data: unknown }>((resolve) => {
        resolveDetail = resolve
      })
      const getFixture = apiClient.get
      const get = vi.spyOn(apiClient, 'get').mockImplementation((url) => {
        if (url === '/api/token/1') {
          return Promise.resolve({ data: { success: true, data: first } })
        }
        if (url === '/api/token/2') return detail
        return getFixture(url)
      })
      const put = vi
        .spyOn(api, 'put')
        .mockResolvedValue({ data: { success: true } })
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      renderedDialog = { queryClient }
      const close = vi.fn()
      const tree = (currentRow: ApiKey, open: boolean) => (
        <QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={i18n}>
            <ApiKeysProvider>
              <ApiKeysMutateDialog
                open={open}
                currentRow={currentRow}
                onOpenChange={close}
              />
            </ApiKeysProvider>
          </I18nextProvider>
        </QueryClientProvider>
      )
      const view = render(tree(first, true))
      await waitFor(() =>
        expect(findButton('Save changes', true)).toBeEnabled()
      )
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Clear' })).toBeVisible()
      )

      if (finish === 'save') {
        fireEvent.click(findButton('Save changes', true))
        await waitFor(() => expect(put).toHaveBeenCalled())
        expect(put.mock.calls[0][1]).toMatchObject({
          id: 1,
          expired_time: 2000000000,
          group_route_config: first.group_route_config,
          group_route_sticky: true,
        })
      } else {
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
      }
      await waitFor(() => expect(close.mock.calls[0]?.[0]).toBe(false))
      view.rerender(tree(first, false))
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      )
      view.rerender(tree(second, true))
      await waitFor(() => expect(get).toHaveBeenCalledWith('/api/token/2'))
      expect(findButton('Save changes', true)).toBeDisabled()
      await act(async () =>
        resolveDetail({ data: { success: true, data: second } })
      )
      await waitFor(() =>
        expect(findButton('Save changes', true)).toBeEnabled()
      )
      expect(
        screen.getByRole('button', {
          name: /^Never expires(?: Never expires)?$/,
        })
      ).toBeVisible()
      expect(
        screen.queryByRole('button', { name: 'Clear' })
      ).not.toBeInTheDocument()
      fireEvent.click(findButton('Save changes', true))
      await waitFor(() =>
        expect(put).toHaveBeenLastCalledWith(
          '/api/token/',
          expect.objectContaining({
            id: 2,
            expired_time: -1,
            group: 'default',
            group_route_config: '',
            group_route_sticky: false,
          })
        )
      )
    }
  )

  test.each(['Never', 'Clear'])(
    'submits a non-expiring key when its date is cleared with %s',
    async (action) => {
      const payloads: Array<Record<string, unknown>> = []
      installApiFixtures(payloads)
      await renderCreateDialog()
      changeInput(getControlByLabel('Name'), 'no-expiry')
      fireEvent.click(screen.getByRole('button', { name: '1 Month' }))
      expect(screen.getByRole('button', { name: 'Clear' })).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: action }))
      expect(
        screen.getByRole('button', {
          name: /^Never expires(?: Never expires)?$/,
        })
      ).toBeVisible()
      expect(
        screen.queryByRole('button', { name: 'Clear' })
      ).not.toBeInTheDocument()
      fireEvent.click(findButton('Save changes', true))
      await waitFor(() => expect(payloads).toHaveLength(1))
      expect(payloads[0]?.expired_time).toBe(-1)
    }
  )
})

describe('API key quota resets', () => {
  test('only limited keys can select a recurring reset when created', async () => {
    const created: Array<Record<string, unknown>> = []
    installApiFixtures(created)
    await renderCreateDialog()
    const user = userEvent.setup()
    expect(screen.queryByLabelText('Reset Period')).toBeNull()
    await user.click(screen.getByRole('switch', { name: 'Unlimited Quota' }))
    const period = screen.getByLabelText('Reset Period')
    expect(period).toHaveTextContent('No Reset')
    await user.click(period)
    await user.click(await screen.findByRole('option', { name: 'Weekly' }))
    changeInput(getControlByLabel('Name'), 'weekly')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({
      quota_reset_period: 'weekly',
      unlimited_quota: false,
    })
    expect(created[0].remain_quota).toBeGreaterThan(0)
  })

  test('restores an exhausted key to its saved limit only after saving', async () => {
    installApiFixtures([], false)
    const key: ApiKey = {
      id: 12,
      name: 'chat',
      auto_groups: null,
      key: '',
      status: 4,
      group: 'default',
      remain_quota: 0,
      quota_limit: 5000000,
      quota_reset_period: 'daily',
      quota_next_reset_at: 1900000000,
      used_quota: 15000000,
      unlimited_quota: false,
      expired_time: -1,
      created_time: 1,
      accessed_time: 1,
      model_limits_enabled: false,
      model_limits: '',
      allow_ips: '',
      allow_user_quota_query: true,
      cross_group_retry: false,
      group_route_config: '',
      group_route_sticky: false,
    }
    const get = apiClient.get
    apiClient.get = async (url) =>
      url === '/api/token/12'
        ? { data: { success: true, data: key } }
        : get(url)
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    await renderCreateDialog(false, key)
    expect(await screen.findByLabelText('Reset Period')).toHaveTextContent(
      'Daily'
    )
    const button = screen.getByRole('button', { name: 'Reset quota' })
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(put).not.toHaveBeenCalled()
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/token/',
        expect.objectContaining({
          id: 12,
          quota_limit: 5000000,
          quota_reset_period: 'daily',
          reset_quota: true,
        })
      )
    )
  })
})

describe('API keys mutate dialog user quota query switch', () => {
  test('sends false for a new key after the switch, which starts on, is turned off', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    installApiFixtures(createdPayloads)
    await renderCreateDialog()

    fireEvent.click(findButton('Advanced Settings', true))
    const quotaQuerySwitch = await screen.findByRole('switch', {
      name: 'Allow querying user quota',
    })
    expect(quotaQuerySwitch).toBeChecked()
    fireEvent.click(quotaQuerySwitch)
    expect(quotaQuerySwitch).not.toBeChecked()

    changeInput(getControlByLabel('Name'), 'no-user-quota')
    fireEvent.click(findButton('Save changes', true))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]?.allow_user_quota_query).toBe(false)
  })
})

describe('API key batch editing', () => {
  async function renderBatchDrawer() {
    installApiFixtures([])
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    renderedDialog = { queryClient }
    const onOpenChange = vi.fn()
    const onBatchSuccess = vi.fn()
    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ApiKeysProvider>
            <ApiKeysMutateDialog
              open
              batchIds={[11, 12]}
              onOpenChange={onOpenChange}
              onBatchSuccess={onBatchSuccess}
            />
          </ApiKeysProvider>
        </I18nextProvider>
      </QueryClientProvider>
    )
    await screen.findByRole('heading', { name: 'Edit 2 API key(s)' })
    return { onOpenChange, onBatchSuccess }
  }

  test('selecting only quota-query permission sends false without changing other settings', async () => {
    const requests: unknown[] = []
    apiClient.put = async (url, data) => {
      expect(url).toBe('/api/token/batch')
      requests.push(data)
      return { data: { success: true, data: 2 } }
    }
    const { onBatchSuccess, onOpenChange } = await renderBatchDrawer()
    const save = screen.getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    const user = userEvent.setup()
    await user.click(
      screen.getByRole('checkbox', { name: 'Allow querying user quota' })
    )
    const permission = await screen.findByRole('switch', {
      name: 'Allow querying user quota',
    })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(permission)
    await user.click(save)
    await waitFor(() => expect(onBatchSuccess).toHaveBeenCalledOnce())
    expect(requests).toEqual([
      { ids: [11, 12], updates: { allow_user_quota_query: false } },
    ])
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('batch routing requires an explicit choice instead of applying the creation template', async () => {
    await renderBatchDrawer()
    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: 'Group Routing' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    )
    expect(screen.getByRole('radio', { name: 'Single group' })).toBeChecked()
    expect(
      screen.queryByRole('combobox', { name: 'Routing template' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add group routing rule' })
    ).not.toBeInTheDocument()
  })

  test('batch routing uses a single pane until a settings field is selected', async () => {
    await renderBatchDrawer()
    const user = userEvent.setup()
    const dialog = screen.getByRole('dialog')
    await user.click(screen.getByRole('checkbox', { name: 'Group Routing' }))
    expect(dialog).toHaveClass('sm:max-w-3xl')
    const settings = dialog.querySelector('[data-slot="key-settings-panel"]')
    expect(settings).toHaveClass('hidden')

    await user.click(screen.getByRole('checkbox', { name: 'Name' }))
    expect(dialog).not.toHaveClass('sm:max-w-3xl')
    expect(settings).not.toHaveClass('hidden')
    expect(settings).toHaveClass('lg:border-s')
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeVisible()
    expect(screen.getByRole('group', { name: 'Group' })).toBeVisible()
  })

  test('pending batch update disables saving and closing until the result arrives', async () => {
    let finish!: (result: { data: unknown }) => void
    apiClient.put = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const { onOpenChange, onBatchSuccess } = await renderBatchDrawer()
    const user = userEvent.setup()
    await user.click(
      screen.getByRole('checkbox', { name: 'IP Whitelist (supports CIDR)' })
    )
    const save = screen.getByRole('button', { name: 'Save changes' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled()
    expect(
      screen
        .getAllByRole('button', { name: 'Close' })
        .some((button) => button.hasAttribute('disabled'))
    ).toBe(true)
    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    await act(async () => finish({ data: { success: true, data: 2 } }))
    await waitFor(() => expect(onBatchSuccess).toHaveBeenCalledOnce())
  })

  test('failed batch update keeps the form and selection available for retry', async () => {
    const requests: unknown[] = []
    apiClient.put = async (_url, data) => {
      requests.push(data)
      return {
        data: { success: false, message: 'API keys not found or inaccessible' },
      }
    }
    const { onBatchSuccess, onOpenChange } = await renderBatchDrawer()
    const user = userEvent.setup()
    await user.click(
      screen.getByRole('checkbox', { name: 'IP Whitelist (supports CIDR)' })
    )
    const save = screen.getByRole('button', { name: 'Save changes' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toEqual({ ids: [11, 12], updates: { allow_ips: '' } })
    expect(onBatchSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(save).toBeEnabled()
  })

  test('deselecting an edited field excludes it from the batch request', async () => {
    const requests: unknown[] = []
    apiClient.put = async (_url, data) => {
      requests.push(data)
      return { data: { success: true, data: 2 } }
    }
    await renderBatchDrawer()
    const user = userEvent.setup()
    const name = screen.getByRole('checkbox', { name: 'Name' })
    await user.click(name)
    await user.type(
      await screen.findByRole('textbox', { name: 'Name' }),
      'shared-name'
    )
    await user.click(name)
    await user.click(screen.getByRole('checkbox', { name: 'Expiration Time' }))
    const save = screen.getByRole('button', { name: 'Save changes' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() =>
      expect(requests).toEqual([
        { ids: [11, 12], updates: { expired_time: -1 } },
      ])
    )
  })
})
