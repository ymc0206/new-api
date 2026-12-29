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
/* @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { QQBotSettingsSection } from '../qq-bot-settings-section'

const { get, post, put } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ api: { get, post, put } }))
vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: { server_address: 'https://gateway.example' } }),
}))
const settings = {
  enabled: false,
  app_id: '12345',
  groups: 'example-group',
  site_url: 'https://obsolete.example',
  chat_source: 'disabled',
  chat_protocol: 'chat_completions',
  chat_base_url: '',
  chat_token_id: 0,
  chat_model: '',
  app_secret_configured: true,
  chat_key_configured: false,
  legacy_chat_key: false,
  revision: 'original',
  callback_path: '/api/qqbot/webhook',
}

beforeEach(() => vi.resetAllMocks())

function renderSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const actions = document.createElement('div')
  document.body.append(actions)
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SettingsPageProvider actionsContainer={actions}>
        <QQBotSettingsSection />
      </SettingsPageProvider>
    </QueryClientProvider>
  )
  return () => {
    view.unmount()
    actions.remove()
    queryClient.clear()
  }
}

it('stacks connection and group settings on narrow screens and keeps chat in its own tab', async () => {
  const callback_path = `/api/${'a'.repeat(90)}/webhook`
  get.mockResolvedValue({
    data: { success: true, data: { ...settings, callback_path } },
  })
  const cleanup = renderSettings()
  try {
    const layout = await screen.findByRole('group', { name: 'QQ Bot' })
    expect(layout).toHaveClass('grid-cols-1', '@min-[52rem]:grid-cols-2')
    const connection = within(layout).getByRole('region', {
      name: 'QQ connection',
    })
    expect(
      within(connection).queryByLabelText('Official website URL')
    ).toBeNull()
    const groups = within(layout).getByRole('region', {
      name: 'QQ group management',
    })
    expect(
      within(connection).getByText(`https://gateway.example${callback_path}`)
    ).toHaveClass('break-all')
    for (const label of [
      'Allowed QQ groups',
      'QQ notification groups',
      'QQ groups with automatic admission',
    ]) {
      expect(
        within(groups).getByRole('combobox', { name: label })
      ).toBeVisible()
    }
    expect(
      within(groups).getByText(
        /GROUP_JOIN_REQUEST.*网站用户名.*站点用户名.*email.*ID/
      )
    ).toBeVisible()
    expect(within(groups).queryByText(/网站入群验证码/)).toBeNull()
    expect(within(groups).getByRole('button', { name: 'Manage' })).toBeVisible()
    expect(screen.queryByPlaceholderText('Group remark')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'AI Chat' })).toBeNull()
    const general = screen.getByRole('tab', {
      name: 'General Settings',
      selected: true,
    })
    const user = userEvent.setup()
    general.focus()
    await user.keyboard('{ArrowRight}')
    const chatTab = screen.getByRole('tab', { name: 'AI Chat' })
    expect(chatTab).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(chatTab).toHaveAttribute('aria-selected', 'true')
    expect(layout).not.toBeVisible()
    const chat = screen.getByRole('tabpanel', { name: 'AI Chat' })
    expect(
      within(chat).getByRole('button', { name: 'Disabled', pressed: true })
    ).toBeVisible()
  } finally {
    cleanup()
  }
})

it('requires a model and an auto-approval group before opting into AI admission', async () => {
  get.mockResolvedValue({ data: { success: true, data: settings } })
  put.mockImplementation(
    async (_url: string, values: Record<string, unknown>) => ({
      data: {
        success: true,
        data: { ...settings, ...values, revision: 'updated' },
      },
    })
  )
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    const name = 'AI-assisted admission'
    const toggle = await screen.findByRole('switch', { name })
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    await user.click(
      screen.getByLabelText('QQ groups with automatic admission')
    )
    await user.click(
      await screen.findByRole('option', { name: 'example-group' })
    )
    await user.keyboard('{Escape}')
    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('tab', { name: 'AI Chat' }))
    await user.click(screen.getByRole('button', { name: 'External' }))
    await user.type(
      screen.getByLabelText('API Base URL'),
      'https://example.com/v1'
    )
    await user.type(screen.getByLabelText('API Key'), 'test-key')
    await user.type(screen.getByLabelText('Model'), 'test-model')
    await user.click(screen.getByRole('tab', { name: 'General Settings' }))
    expect(toggle).not.toHaveAttribute('aria-disabled', 'true')
    expect(
      screen.getByText(/After masking recognized account details/)
    ).toBeVisible()
    expect(toggle).not.toBeChecked()
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeChecked()
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          ai_admission_enabled: true,
          admission_groups: 'example-group',
        })
      )
    )
    await waitFor(() =>
      expect(screen.getByRole('switch', { name })).not.toHaveAttribute(
        'aria-disabled',
        'true'
      )
    )
    expect(screen.getByRole('switch', { name })).toBeChecked()
    await user.click(screen.getByRole('tab', { name: 'AI Chat' }))
    await user.click(screen.getByRole('button', { name: 'Disabled' }))
    await user.click(screen.getByRole('tab', { name: 'General Settings' }))
    expect(screen.getByRole('switch', { name })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenLastCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({ ai_admission_enabled: false })
      )
    )
  } finally {
    cleanup()
  }
})

it('saves QQ bot settings and credentials without requesting password verification', async () => {
  get.mockResolvedValue({ data: { success: true, data: settings } })
  put.mockResolvedValue({
    data: {
      success: true,
      data: { ...settings, enabled: true, revision: 'updated' },
    },
  })
  const cleanup = renderSettings()
  try {
    expect(
      await screen.findByText('https://gateway.example/api/qqbot/webhook')
    ).toBeTruthy()
    const admissionGroups = screen.getByLabelText(
      'QQ groups with automatic admission'
    )
    const user = userEvent.setup()
    await user.click(admissionGroups)
    await user.click(
      await screen.findByRole('option', { name: 'example-group' })
    )
    await user.keyboard('{Escape}')
    expect(
      screen.getByText(/C2C_MESSAGE_CREATE for private account linking/)
    ).toBeVisible()
    const secret = screen.getByLabelText(
      'QQ Bot App Secret'
    ) as HTMLInputElement
    expect(secret.value).toBe('')
    expect(secret.placeholder).toBe('Configured')
    fireEvent.change(secret, { target: { value: 'replacement' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable QQ Bot' }))

    const save = screen.getByRole('button', { name: /save changes/i })
    fireEvent.click(save)
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          enabled: true,
          app_secret: 'replacement',
          chat_key: '',
          admission_groups: 'example-group',
          revision: 'original',
        })
      )
    )
    expect(put.mock.calls[0][1]).not.toHaveProperty('site_url')
    expect((save as HTMLButtonElement).disabled).toBe(false)
    await waitFor(() => {
      const field = screen.getByLabelText(
        'QQ Bot App Secret'
      ) as HTMLInputElement
      expect(field.value).toBe('')
    })
  } finally {
    cleanup()
  }
})

it('retries a temporary settings request before showing the error state', async () => {
  get.mockRejectedValueOnce(new Error('temporary gateway failure'))
  get.mockResolvedValueOnce({ data: { success: true, data: settings } })
  const cleanup = renderSettings()
  try {
    expect(
      await screen.findByText('https://gateway.example/api/qqbot/webhook')
    ).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Failed to load settings')).toBeNull()
  } finally {
    cleanup()
  }
})

it('manages a discovered group and selects it by name without reauthentication', async () => {
  get.mockImplementation(async (url: string, config) => ({
    data: {
      success: true,
      data: url.endsWith('/discovered-groups')
        ? ['test-group', 'example-group']
        : url.endsWith('/group-info')
          ? {
              status: 'available',
              name:
                config.params.group_openid === 'test-group'
                  ? 'Support'
                  : 'Team',
              member_count: 256,
            }
          : { ...settings, enabled: true },
    },
  }))
  put.mockImplementation(async (_url, values) => ({
    data: { success: true, data: { ...settings, ...values, revision: 'new' } },
  }))
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    await user.click(await screen.findByRole('button', { name: 'Manage' }))
    const dialog = within(await screen.findByRole('dialog'))
    const picker = await dialog.findByRole('combobox', {
      name: 'Select a discovered QQ group',
    })
    await user.type(picker, 'Support')
    expect(screen.queryByRole('option', { name: /Team/ })).toBeNull()
    await user.click(
      await screen.findByRole('option', { name: /Support.*256.*test-group/ })
    )
    await user.click(dialog.getByRole('button', { name: 'Add' }))
    expect(dialog.getByLabelText('Group remark · test-group')).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Apply' }))
    expect(put).not.toHaveBeenCalled()
    const allowed = screen.getByRole('combobox', { name: 'Allowed QQ groups' })
    await user.type(allowed, 'Support')
    await user.click(await screen.findByRole('option', { name: /Support/ }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          managed_groups: ['example-group', 'test-group'],
          groups: 'example-group,test-group',
        })
      )
    )
  } finally {
    cleanup()
  }
})

it('shows discovery instructions and discards unsaved changes on cancel', async () => {
  get.mockImplementation(async (url: string) => ({
    data: {
      success: true,
      data: url.endsWith('/discovered-groups')
        ? []
        : url.endsWith('/group-info')
          ? { status: 'unavailable' }
          : { ...settings, enabled: true },
    },
  }))
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    await user.click(await screen.findByRole('button', { name: 'Manage' }))
    expect(
      await screen.findByText('Mention the bot in a QQ group to discover it.')
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    await user.type(screen.getByPlaceholderText('Group remark'), 'Draft')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Manage' }))
    expect(screen.getByPlaceholderText('Group remark')).toHaveValue('')
  } finally {
    cleanup()
  }
})

it('explains a saved key with an unavailable route without loading stale groups', async () => {
  const token = {
    id: 38,
    name: 'Old key',
    status: 1,
    unlimited_quota: false,
    remain_quota: 50,
    expired_time: -1,
    routing_template_available: false,
    routing_template_id: 'missing',
  }
  get.mockImplementation(async (url: string) => ({
    data: {
      success: true,
      data: url.startsWith('/api/token/')
        ? { items: [token], total: 1 }
        : url.endsWith('/chat-options')
          ? { groups: ['vip'], models: ['old-model'] }
          : {
              ...settings,
              chat_source: 'builtin',
              chat_token_id: 38,
              chat_group: 'vip',
              chat_model: 'old-model',
            },
    },
  }))
  const cleanup = renderSettings()
  try {
    await userEvent
      .setup()
      .click(await screen.findByRole('tab', { name: 'AI Chat' }))
    expect(
      await screen.findByText('Routing template is unavailable')
    ).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Group' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled()
    expect(get.mock.calls.some(([url]) => url.endsWith('/chat-options'))).toBe(
      false
    )
  } finally {
    cleanup()
  }
})

it('loads models directly from the key and clears them when switching to external', async () => {
  get.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/token/')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                id: 34,
                name: 'Bot key',
                status: 1,
                unlimited_quota: false,
                remain_quota: 10,
                expired_time: -1,
              },
              {
                id: 35,
                name: 'codex',
                status: 1,
                unlimited_quota: true,
                remain_quota: 0,
                expired_time: -1,
              },
              {
                id: 36,
                name: 'Past',
                status: 1,
                unlimited_quota: false,
                remain_quota: 10,
                expired_time: 1,
              },
              {
                id: 37,
                name: 'Empty',
                status: 1,
                unlimited_quota: false,
                remain_quota: 0,
                expired_time: -1,
              },
            ],
            total: 4,
          },
        },
      }
    }
    if (url.endsWith('/chat-options')) {
      return {
        data: {
          success: true,
          data: {
            models: ['bot-model'],
          },
        },
      }
    }
    return { data: { success: true, data: settings } }
  })
  put.mockImplementation(
    async (_url: string, values: Record<string, unknown>) => ({
      data: {
        success: true,
        data: { ...settings, ...values, revision: 'updated' },
      },
    })
  )
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    expect(
      await screen.findByRole('heading', { name: 'QQ connection' })
    ).toBeTruthy()
    const chat = screen.getByRole('tab', { name: 'AI Chat' })
    await user.click(chat)
    expect(screen.getByRole('heading', { name: 'AI Chat' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Built-in' }))
    expect(screen.getByText('OpenAI Chat Completions')).toBeTruthy()
    expect(
      screen.getByText(/attached images and recent messages/)
    ).toBeVisible()
    expect(screen.queryByLabelText('API Base URL')).toBeNull()
    const key = await screen.findByRole('combobox', { name: 'API Key' })
    await waitFor(() => expect((key as HTMLInputElement).disabled).toBe(false))
    await user.click(key)
    for (const reason of [
      /codex.*quota limit/i,
      /Past.*Expired/,
      /Empty.*Exhausted/,
    ]) {
      expect(
        await screen.findByRole('option', { name: reason })
      ).toHaveAttribute('aria-disabled', 'true')
    }
    expect(get.mock.calls.some(([url]) => url.endsWith('/chat-options'))).toBe(
      false
    )
    await user.type(key, 'Bot')
    await user.click(await screen.findByRole('option', { name: 'Bot key' }))
    expect(screen.queryByRole('combobox', { name: 'Group' })).toBeNull()
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        '/api/option/qqbot/chat-options',
        expect.objectContaining({
          params: { token_id: 34, protocol: 'chat_completions' },
        })
      )
    )
    const model = screen.getByRole('combobox', { name: 'Model' })
    await waitFor(() =>
      expect((model as HTMLInputElement).disabled).toBe(false)
    )
    await user.type(model, 'bot')
    await user.click(await screen.findByRole('option', { name: 'bot-model' }))
    const effort = screen.getByLabelText('Reasoning Effort')
    expect(effort).toHaveTextContent('Low')
    await user.click(effort)
    expect(
      (await screen.findAllByRole('option')).map((item) => item.textContent)
    ).toEqual(['Low', 'Medium', 'High'])
    await user.click(await screen.findByRole('option', { name: 'High' }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          chat_source: 'builtin',
          chat_token_id: 34,
          chat_reasoning_effort: 'high',
          chat_model: 'bot-model',
          chat_key: '',
        })
      )
    )
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'External' }) as HTMLButtonElement)
          .disabled
      ).toBe(false)
    )
    expect(put.mock.calls[0][1]).not.toHaveProperty('chat_group')
    expect(chat).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: 'External' }))
    expect(screen.getByLabelText('Reasoning Effort')).toHaveTextContent('Low')
    expect(screen.queryByRole('combobox', { name: 'Group' })).toBeNull()
    expect(
      (screen.getByLabelText('API Base URL') as HTMLInputElement).value
    ).toBe('')
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('API Key') as HTMLInputElement).value).toBe(
      ''
    )
  } finally {
    cleanup()
  }
})

it('defaults obsolete levels to low and preserves valid effort across protocols', async () => {
  get.mockResolvedValue({
    data: {
      success: true,
      data: {
        ...settings,
        chat_source: 'external',
        chat_reasoning_effort: 'minimal',
      },
    },
  })
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    await user.click(await screen.findByRole('tab', { name: 'AI Chat' }))
    expect(await screen.findByLabelText('Reasoning Effort')).toHaveTextContent(
      'Low'
    )
    await user.click(screen.getByLabelText('Reasoning Effort'))
    await user.click(await screen.findByRole('option', { name: 'Medium' }))
    await user.click(screen.getByLabelText('API protocol'))
    await user.click(
      await screen.findByRole('option', { name: 'Anthropic Messages' })
    )
    const effort = screen.getByLabelText('Reasoning Effort')
    expect(effort).toHaveTextContent('Medium')
    await user.click(effort)
    expect(
      (await screen.findAllByRole('option')).map((item) => item.textContent)
    ).toEqual(['Low', 'Medium', 'High'])
  } finally {
    cleanup()
  }
})

it('fetches the external model list with the current settings and supports keyboard selection', async () => {
  get.mockResolvedValue({ data: { success: true, data: settings } })
  post.mockResolvedValue({
    data: { success: true, data: ['model-alpha', 'model-beta'] },
  })
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    const chat = await screen.findByRole('tab', { name: 'AI Chat' })
    await user.click(chat)
    await user.click(await screen.findByRole('button', { name: 'External' }))
    const fetch = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Fetch Models',
    })
    expect(fetch.disabled).toBe(true)
    await user.type(
      screen.getByLabelText('API Base URL'),
      'https://example.com/v1/'
    )
    expect(fetch.disabled).toBe(true)
    await user.type(screen.getByLabelText('API Key'), 'unsaved-key')
    await user.click(fetch)
    const model = await screen.findByRole<HTMLInputElement>('combobox', {
      name: 'Model',
    })
    expect(post).toHaveBeenCalledWith('/api/option/qqbot/external-models', {
      chat_base_url: 'https://example.com/v1',
      chat_key: 'unsaved-key',
      chat_protocol: 'chat_completions',
    })
    await user.type(model, 'beta')
    await screen.findByRole('option', { name: 'model-beta' })
    await user.keyboard('{ArrowDown}{Enter}')
    expect(model.value).toBe('model-beta')
    await user.click(screen.getByRole('tab', { name: 'General Settings' }))
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    await user.click(chat)
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'model-beta'
    )
    expect(screen.getByLabelText('API Key')).toHaveValue('unsaved-key')
    expect(put).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('API Key'), '-edited')
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Model').value).toBe(
      'model-beta'
    )
  } finally {
    cleanup()
  }
})

it.each([
  { success: true, data: [], feedback: 'No models returned by the upstream' },
  { success: false, data: [], feedback: 'Failed to fetch models' },
])(
  'keeps the manually entered external model when the list reports $feedback',
  async ({ success, data, feedback }) => {
    get.mockResolvedValue({
      data: {
        success: true,
        data: {
          ...settings,
          chat_source: 'external',
          chat_base_url: 'https://example.com/v1',
          chat_model: 'manual-model',
          chat_key_configured: true,
        },
      },
    })
    post.mockResolvedValue({ data: { success, data, message: feedback } })
    const user = userEvent.setup()
    const cleanup = renderSettings()
    try {
      await user.click(await screen.findByRole('tab', { name: 'AI Chat' }))
      await user.click(
        await screen.findByRole('button', { name: 'Fetch Models' })
      )
      expect(await screen.findByText(feedback)).toBeTruthy()
      expect(screen.getByLabelText<HTMLInputElement>('Model').value).toBe(
        'manual-model'
      )
      expect(post).toHaveBeenCalledWith(
        '/api/option/qqbot/external-models',
        expect.objectContaining({ chat_key: '' })
      )
    } finally {
      cleanup()
    }
  }
)

it('searches by remark without QQ permission and saves notifications using the OpenID', async () => {
  get.mockImplementation(async (url: string) => ({
    data: {
      success: true,
      data: url.endsWith('/discovered-groups')
        ? []
        : url.endsWith('/group-info')
          ? { status: 'permission_required' }
          : { ...settings, enabled: true },
    },
  }))
  put.mockImplementation(async (_url, values) => ({
    data: {
      success: true,
      data: { ...settings, ...values, revision: 'saved' },
    },
  }))
  const user = userEvent.setup()
  const cleanup = renderSettings()
  try {
    await user.click(await screen.findByRole('button', { name: 'Manage' }))
    expect(await screen.findByText(/QQ has not granted/)).toBeVisible()
    await user.type(
      await screen.findByPlaceholderText('Group remark'),
      'Support'
    )
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    await user.type(screen.getByLabelText('QQ notification groups'), 'Supp')
    await user.click(await screen.findByRole('option', { name: /Support/ }))
    expect(screen.getAllByText('Support').length).toBeGreaterThanOrEqual(2)
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          group_remarks: { 'example-group': 'Support' },
          notify_groups: 'example-group',
        })
      )
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /save changes/i })
      ).toBeDisabled()
    )
    await user.click(screen.getByRole('button', { name: 'Manage' }))
    expect(screen.getByPlaceholderText('Group remark')).toHaveValue('Support')
  } finally {
    cleanup()
  }
})

it('hides saved group names and remarks when switching App IDs', async () => {
  get.mockImplementation(async (url: string) => ({
    data: {
      success: true,
      data: url.endsWith('/group-info')
        ? { status: 'available', name: 'Team' }
        : {
            ...settings,
            enabled: true,
            group_remarks: { 'example-group': 'VIP' },
          },
    },
  }))
  const cleanup = renderSettings()
  try {
    expect(await screen.findByText('VIP')).toBeVisible()
    fireEvent.change(screen.getByLabelText('QQ Bot App ID'), {
      target: { value: '999' },
    })
    expect(screen.queryByText('VIP')).toBeNull()
    expect(screen.queryByText('Team')).toBeNull()
  } finally {
    cleanup()
  }
})

it('removes group-specific settings when an allowed group is removed', async () => {
  get.mockResolvedValue({
    data: {
      success: true,
      data: {
        ...settings,
        groups: 'alpha,beta',
        group_remarks: { alpha: 'First', beta: 'Second' },
        notify_groups: 'alpha,beta',
        admission_groups: 'alpha',
      },
    },
  })
  put.mockResolvedValue({
    data: { success: true, data: { ...settings, revision: 'removed' } },
  })
  const cleanup = renderSettings()
  try {
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Manage' }))
    await user.click(screen.getByRole('button', { name: 'Remove · alpha' }))
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.queryByDisplayValue('First')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          groups: 'beta',
          group_remarks: { beta: 'Second' },
          notify_groups: 'beta',
          admission_groups: '',
        })
      )
    )
  } finally {
    cleanup()
  }
})

it('keeps group and private switches independent and stays on the commands tab after saving', async () => {
  get.mockResolvedValue({ data: { success: true, data: settings } })
  put.mockResolvedValue({
    data: {
      success: true,
      data: {
        ...settings,
        disabled_commands: ['group.balance', 'group.diagnose'],
        revision: 'saved',
      },
    },
  })
  const cleanup = renderSettings()
  try {
    const user = userEvent.setup()
    const tab = await screen.findByRole('tab', { name: 'Command control' })
    await user.click(tab)
    const balance = (scope: string) =>
      within(screen.getByRole('region', { name: scope })).getByRole('switch', {
        name: /Account balance/,
      })
    expect(balance('Group commands')).toBeChecked()
    await user.click(balance('Group commands'))
    expect(balance('Group commands')).not.toBeChecked()
    expect(balance('Private commands')).toBeChecked()
    const diagnostics = screen.getByRole('switch', {
      name: /Request diagnostics/,
    })
    expect(diagnostics).toBeChecked()
    expect(
      within(
        screen.getByRole('region', { name: 'Private commands' })
      ).queryByRole('switch', { name: /Request diagnostics/ })
    ).toBeNull()
    await user.click(diagnostics)
    expect(diagnostics).not.toBeChecked()
    await user.click(screen.getByRole('tab', { name: 'General Settings' }))
    expect(
      screen.getByRole('switch', { name: 'Enable QQ Bot' })
    ).not.toBeChecked()
    await user.click(tab)
    expect(balance('Group commands')).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          disabled_commands: ['group.balance', 'group.diagnose'],
          groups: settings.groups,
          revision: 'original',
        })
      )
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
    )
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(balance('Group commands')).not.toBeChecked()
  } finally {
    cleanup()
  }
})

it('restores saved command switches on reset and sends an empty list when re-enabled', async () => {
  get.mockResolvedValue({
    data: {
      success: true,
      data: { ...settings, disabled_commands: ['private.checkin'] },
    },
  })
  put.mockResolvedValue({
    data: { success: true, data: { ...settings, revision: 'restored' } },
  })
  const cleanup = renderSettings()
  try {
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('tab', { name: 'Command control' })
    )
    const privateCommands = screen.getByRole('region', {
      name: 'Private commands',
    })
    expect(privateCommands.parentElement).toHaveClass(
      'grid-cols-1',
      '@min-[48rem]:grid-cols-2'
    )
    const checkin = within(privateCommands).getByRole('switch', {
      name: /Daily Check-in/,
    })
    expect(checkin).not.toBeChecked()
    checkin.focus()
    await user.keyboard(' ')
    expect(checkin).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(checkin).not.toBeChecked()
    await user.click(checkin)
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({ disabled_commands: [] })
      )
    )
  } finally {
    cleanup()
  }
})

it('saves notification switches separately from commands and restores them on reset', async () => {
  const saved = {
    ...settings,
    disabled_commands: ['group.price'],
    disabled_notifications: ['channel.fault'],
  }
  get.mockResolvedValue({ data: { success: true, data: saved } })
  put.mockResolvedValue({
    data: {
      success: true,
      data: {
        ...saved,
        disabled_notifications: ['channel.fault', 'group.ratio'],
        revision: 'saved',
      },
    },
  })
  const cleanup = renderSettings()
  try {
    const user = userEvent.setup()
    const tab = await screen.findByRole('tab', { name: 'Notification control' })
    await user.click(tab)
    const toggle = (name: string) => screen.getByRole('switch', { name })
    expect(toggle('Channel failures')).not.toBeChecked()
    expect(toggle('Channel recoveries')).toBeChecked()
    expect(toggle('Group request price changes')).toBeChecked()
    toggle('Group ratio changes').focus()
    await user.keyboard(' ')
    expect(toggle('Group ratio changes')).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(toggle('Group ratio changes')).toBeChecked()
    await user.click(toggle('Group ratio changes'))
    await user.click(screen.getByRole('tab', { name: 'Command control' }))
    await user.click(tab)
    expect(toggle('Group ratio changes')).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/option/qqbot',
        expect.objectContaining({
          disabled_commands: ['group.price'],
          disabled_notifications: ['channel.fault', 'group.ratio'],
        })
      )
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
    )
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(toggle('Group ratio changes')).not.toBeChecked()
    expect(toggle('Models listed')).toBeChecked()
  } finally {
    cleanup()
  }
})
