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
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import { ThemeCustomizationProvider } from '@/context/theme-customization-provider'
import { ThemeProvider } from '@/context/theme-provider'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { Home } from '..'
import {
  HeroTerminalDemo,
  ProtocolPreview,
} from '../components/hero-terminal-demo'

afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
  localStorage.clear()
})

async function renderHome(
  options: {
    template?: string
    authenticated?: boolean
    role?: number
    content?: string
    docs?: string
    sitePreset?: string
    partnershipLink?: string
    mediaWorkspaceLink?: string
    waitForContent?: Promise<void>
    refreshedTemplate?: string
    client?: QueryClient
  } = {}
) {
  if (options.authenticated || options.role) {
    useAuthStore.getState().auth.setUser({
      id: 1,
      username: 'alice',
      role: options.role ?? ROLE.USER,
    })
  }
  useSystemConfigStore.getState().setConfig({ systemName: 'Example Gateway' })
  useSystemConfigStore.getState().setLoading(false)
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/home_page_content') await options.waitForContent
    if (url === '/api/status') {
      return {
        data: {
          success: true,
          data: {
            homepage_template: options.refreshedTemplate ?? options.template,
          },
        },
      }
    }
    return {
      data: {
        success: true,
        data: url === '/api/home_page_content' ? (options.content ?? '') : '',
      },
    }
  })
  const client =
    options.client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
  client.setQueryData(['status'], {
    homepage_template: options.template,
    partnership_link: options.partnershipLink,
    media_workspace_link: options.mediaWorkspaceLink,
    docs_link: options.docs ?? 'https://example.com/docs',
  })
  const router = createRouter({
    routeTree: createRootRoute({ component: Home }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const view = render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <ThemeProvider defaultTheme='light'>
          <ThemeCustomizationProvider sitePreset={options.sitePreset}>
            <RouterProvider router={router} />
          </ThemeCustomizationProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>
  )
  return { ...view, client }
}

test.each([undefined, ROLE.USER, ROLE.ADMIN])(
  'role %s sees only the published homepage and cannot choose a template',
  async (role) => {
    localStorage.setItem('newapi:theme:v1:homepage', 'atlas')
    const view = await renderHome({
      role,
      template: 'papaya',
      sitePreset: 'orbit',
    })
    expect(await screen.findByRole('main', { busy: false })).toHaveAttribute(
      'data-template',
      'papaya'
    )
    expect(
      screen.queryByRole('button', { name: 'Homepage template' })
    ).not.toBeInTheDocument()
    expect(document.body).toHaveAttribute('data-theme-preset', 'orbit')
    view.unmount()
    view.client.clear()
  }
)

test('only a super admin can preview, cancel and publish independently of the color preset', async () => {
  const user = userEvent.setup()
  const save = vi
    .spyOn(api, 'put')
    .mockResolvedValueOnce({
      data: { success: false, message: 'Failed to update setting' },
    })
    .mockResolvedValue({ data: { success: true } })
  const view = await renderHome({
    role: ROLE.SUPER_ADMIN,
    template: 'terminal',
    refreshedTemplate: 'cobalt',
    sitePreset: 'cloud-peaks',
  })
  const main = await screen.findByRole('main', { busy: false })
  expect(main).toHaveAttribute('data-template', 'original')
  const button = screen.getByRole('button', { name: 'Homepage template' })
  await user.click(button)
  const group = within(
    await screen.findByRole('radiogroup', { name: 'Templates' })
  )
  expect(group.getAllByRole('radio')).toHaveLength(8)
  expect(group.getByRole('radio', { name: 'New API original' })).toBeChecked()
  expect(group.getByRole('radio', { name: 'Model Hub' })).toBeVisible()
  expect(group.queryByRole('radio', { name: 'Atlas' })).toBeNull()
  expect(group.queryByRole('radio', { name: 'Developer console' })).toBeNull()
  await user.click(group.getByRole('radio', { name: /papaya/i }))
  expect(document.querySelector('main')).toHaveAttribute(
    'data-template',
    'papaya'
  )
  expect(document.body).toHaveAttribute('data-theme-preset', 'cloud-peaks')
  await user.click(group.getByRole('radio', { name: /orbit/i }))
  expect(document.querySelector('header')).toHaveClass('home-header-orbit')
  await user.keyboard('{Escape}')
  expect(await screen.findByRole('main', { busy: false })).toHaveAttribute(
    'data-template',
    'original'
  )
  expect(screen.getByRole('banner')).not.toHaveClass('home-header-orbit')
  expect(save).not.toHaveBeenCalled()
  await user.click(button)
  await user.click(await screen.findByRole('radio', { name: /cobalt/i }))
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const retry = screen.getByRole('button', { name: 'Save changes' })
  await waitFor(() => expect(retry).toBeEnabled())
  expect(screen.getByRole('radio', { name: /cobalt/i })).toBeChecked()
  await user.click(retry)
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(save).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('main')).toHaveAttribute('data-template', 'cobalt')
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith('/api/option/', {
      key: 'general_setting.homepage_template',
      value: 'cobalt',
    })
  )
  expect(document.body).toHaveAttribute('data-theme-preset', 'cloud-peaks')
  expect(localStorage.getItem('newapi:theme:v1:homepage')).toBeNull()
  expect(localStorage.getItem('newapi:theme:v1:preset')).toBeNull()
  view.unmount()
  view.client.clear()
})

test('the orbit header overlays the sky, floats on scroll and switches contrast for the mobile menu', async () => {
  const view = await renderHome({ template: 'orbit', sitePreset: 'papaya' })
  await screen.findByRole('main', { busy: false })
  const header = screen.getByRole('banner')
  expect(header).toHaveClass('home-header-orbit')
  expect(header).toHaveAttribute('data-scrolled', 'false')
  const menu = within(header).getByRole('button', {
    name: 'Toggle navigation menu',
  })
  expect(menu).toHaveAttribute('aria-expanded', 'false')
  const user = userEvent.setup()
  await user.click(menu)
  expect(menu).toHaveAttribute('aria-expanded', 'true')
  expect(header).toHaveAttribute('data-menu-open', 'true')
  await user.click(menu)
  expect(header).toHaveAttribute('data-menu-open', 'false')
  try {
    vi.stubGlobal('scrollY', 90)
    act(() => {
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header).toHaveAttribute('data-scrolled', 'true')
    expect(document.body).toHaveAttribute('data-theme-preset', 'papaya')
  } finally {
    vi.unstubAllGlobals()
    view.unmount()
    view.client.clear()
  }
})

test('hovering a model previews its request and leaving restores the pinned model', async () => {
  const user = userEvent.setup()
  render(<ProtocolPreview template='orbit' />)
  const claude = screen.getByRole('button', { name: 'Claude' })
  const gemini = screen.getByRole('button', { name: 'Gemini' })
  await user.click(claude)
  await user.hover(gemini)
  expect(
    screen.getByRole('button', { name: /API request example · Gemini/ })
  ).toHaveTextContent('generateContent')
  expect(claude).toHaveAttribute('aria-pressed', 'true')
  await user.unhover(gemini)
  expect(
    screen.getByRole('button', { name: /API request example · Claude/ })
  ).toHaveTextContent('/v1/messages')
})

test('changing personal appearance preserves the original gateway layout and API demonstration', async () => {
  const user = userEvent.setup()
  const view = await renderHome({ template: 'unknown' })
  await screen.findByRole('heading', {
    level: 1,
    name: /Unified API Gateway for/,
  })
  await user.click(screen.getAllByRole('button', { name: 'Toggle theme' })[0])
  await user.click(
    await screen.findByRole('menuitemradio', {
      name: /preset.cloud-peaks|Cloud Peaks/,
    })
  )
  expect(localStorage.getItem('newapi:theme:v1:preset')).toBe('cloud-peaks')
  expect(screen.getByRole('main')).toHaveAttribute('data-template', 'original')
  const demo = within(
    screen.getByRole('group', { name: 'API request example' })
  )
  expect(
    demo.getByText('/v1/chat/completions', { selector: 'code' })
  ).toBeVisible()
  await user.click(demo.getByRole('button', { name: 'Claude' }))
  expect(
    await demo.findByText('/v1/messages', { selector: 'code' })
  ).toBeVisible()
  view.unmount()
  view.client.clear()
})

test.each([
  ['cobalt', 'Get Started', '/sign-up'],
  ['papaya', 'Start creating', 'https://image.xingsuanzc.top'],
  ['orbit', 'Explore models', '/pricing'],
  ['studio', 'Start creating', 'https://image.xingsuanzc.top'],
  ['atlas', 'Get Started', '/sign-up'],
] as const)(
  '%s shows gateway messaging and both personal and business entry points',
  async (template, action, href) => {
    const view = await renderHome({
      template,
      partnershipLink: 'https://example.com/inquiry',
    })
    const hero = within(
      await screen.findByRole('region', { name: /Unified API Gateway for/ })
    )
    expect(
      hero.getByText('AI Application Infrastructure Foundation')
    ).toBeVisible()
    expect(hero.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Vast Range of AI Models'
    )
    expect(hero.getByRole('link', { name: action })).toHaveAttribute(
      'href',
      href
    )
    const teams = screen.getByRole('region', { name: 'AI access for teams' })
    expect(hero.getByRole('link', { name: 'Get Started' })).toHaveAttribute(
      'href',
      '/sign-up'
    )
    expect(
      hero.queryByRole('link', { name: 'Enterprise integration' })
    ).toBeNull()
    const inquiry = within(teams).getByRole('link', {
      name: 'Contact our team',
    })
    expect(inquiry).toHaveAttribute('href', 'https://example.com/inquiry')
    expect(inquiry).toHaveAttribute('rel', 'noopener noreferrer')
    if (template === 'studio') {
      expect(
        hero.getByRole('button', { name: /API request example/ })
      ).toBeVisible()
    }
    view.unmount()
    view.client.clear()
  }
)

test.each([
  ['studio', 'Start creating'],
  ['aurora', 'Media workspace'],
])(
  '%s uses the configured workspace for all media links',
  async (template, label) => {
    const view = await renderHome({
      template,
      mediaWorkspaceLink: 'https://media.example.com/create?from={origin}',
    })
    const hero = await screen.findByRole('region', {
      name: /Unified API Gateway for/,
    })
    const media = screen.getByRole('region', { name: 'Media workspace' })
    for (const link of [
      within(hero).getByRole('link', { name: label }),
      within(media).getByRole('link', { name: 'Start creating' }),
      within(screen.getByRole('contentinfo')).getByRole('link', {
        name: 'Media workspace',
      }),
    ]) {
      expect(link).toHaveAttribute(
        'href',
        `https://media.example.com/create?from=${window.location.origin}`
      )
    }
    view.unmount()
    view.client.clear()
  }
)

test('a configured gateway keeps the selected template under Cloud Peaks and rejects invalid links', async () => {
  const view = await renderHome({
    template: 'prism',
    sitePreset: 'cloud-peaks',
    partnershipLink: 'javascript:void(0)',
    mediaWorkspaceLink: 'javascript:void(0)',
  })
  expect(await screen.findByRole('main', { busy: false })).toHaveAttribute(
    'data-template',
    'prism'
  )
  expect(screen.queryByRole('link', { name: 'Contact our team' })).toBeNull()
  expect(
    screen.getByRole('link', { name: 'Explore image models' })
  ).toHaveAttribute('href', '/pricing?endpointType=image-generation')
  for (const link of screen.getAllByRole('link', { name: 'Media workspace' })) {
    expect(link).toHaveAttribute('href', 'https://image.xingsuanzc.top')
  }
  view.unmount()
  view.client.clear()
})

test('visitors see the enterprise homepage with working start, model, and configured documentation links', async () => {
  const { unmount, client } = await renderHome({ template: 'aurora' })
  await screen.findByRole('heading', {
    level: 1,
    name: /Unified API Gateway for/,
  })
  const main = within(screen.getByRole('main'))
  expect(main.getAllByRole('link', { name: /Get Started/ })).toHaveLength(2)
  for (const link of main.getAllByRole('link', { name: /Get Started/ })) {
    expect(link).toHaveAttribute('href', '/sign-up')
  }
  for (const link of main.getAllByRole('link', { name: /Explore models/ })) {
    expect(link).toHaveAttribute('href', '/pricing')
  }
  expect(
    main.getAllByRole('link', { name: /Read the documentation/ })[0]
  ).toHaveAttribute('href', 'https://example.com/docs')
  expect(
    main.getAllByRole('link', { name: /Read the documentation/ })[0]
  ).toHaveAttribute('rel', 'noopener noreferrer')
  const hero = within(
    screen.getByRole('region', { name: /Unified API Gateway for/ })
  )
  const workspace = main.getByRole('region', { name: 'Media workspace' })
  expect(hero.getByRole('link', { name: 'Media workspace' })).toHaveAttribute(
    'href',
    'https://image.xingsuanzc.top'
  )
  expect(
    within(workspace).getByRole('link', { name: 'Explore image models' })
  ).toHaveAttribute('href', '/pricing?endpointType=image-generation')
  for (const role of ['banner', 'contentinfo']) {
    const nav = within(screen.getByRole(role))
    expect(nav.getByRole('link', { name: 'Site status' })).toHaveAttribute(
      'href',
      '/site-status'
    )
    expect(nav.queryByRole('link', { name: 'Intelligence Monitor' })).toBeNull()
  }
  expect(
    hero.getByRole('link', { name: 'Intelligence Monitor' })
  ).toHaveAttribute('href', '/site-status')
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent(
    'AI image creation'
  )
  expect(
    within(workspace).getByRole('link', { name: 'Start creating' })
  ).toHaveAttribute('href', 'https://image.xingsuanzc.top')
  expect(main.getByRole('img', { name: 'Alpine lake' })).toHaveAttribute(
    'src',
    '/images/home/lake.webp'
  )
  for (const strength of [
    'Access by project',
    'Spending controls',
    'Usage logs',
    'Service monitoring',
  ]) {
    expect(main.getByText(strength)).toBeVisible()
  }
  expect(main.getByRole('heading', { name: 'Media workspace' })).toBeVisible()
  expect(
    main.queryByRole('link', { name: /Contact|Enterprise partnership/ })
  ).not.toBeInTheDocument()
  unmount()
  client.clear()
})

test.each(['atlas', 'prism', 'aurora', 'papaya', 'cobalt', 'orbit', 'studio'])(
  '%s connects six model families to a single gateway and opens compatible examples by keyboard',
  async (template) => {
    const user = userEvent.setup()
    const view = await renderHome({ template })
    const hero = within(
      await screen.findByRole('region', { name: /Unified API Gateway for/ })
    )
    expect(
      hero.getByText('AI Application Infrastructure Foundation')
    ).toBeVisible()
    const overview = hero.getByRole('figure', { name: 'Integration overview' })
    // Focusing a model must scroll the page without shifting the artwork inside the hero.
    expect(overview.closest('.home-hero')).toHaveClass('overflow-clip')
    const diagram = within(overview)
    expect(diagram.getAllByRole('button')).toHaveLength(6)
    for (const name of [
      'OpenAI',
      'Claude',
      'Gemini',
      'DeepSeek',
      'Qwen',
      'Llama',
    ]) {
      expect(diagram.getByRole('button', { name })).toBeVisible()
    }
    expect(hero.queryByRole('list', { name: 'Model ecosystems' })).toBeNull()
    if (template === 'atlas') {
      expect(diagram.getByText('Models, tools and workflows')).toBeVisible()
    }
    const qwen = diagram.getByRole('button', { name: 'Qwen' })
    qwen.focus()
    await user.keyboard('{Enter}')
    expect(qwen).toHaveAttribute('aria-pressed', 'true')
    await user.click(
      hero.getByRole('button', { name: /API request example · Qwen/ })
    )
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('tab', { name: 'OpenAI' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(dialog.getByRole('tabpanel')).toHaveTextContent(
      '/v1/chat/completions'
    )
    view.unmount()
    view.client.clear()
  }
)

test.each(['atlas', 'aurora'])(
  '%s displays the configured site title only in the hero diagram and follows title changes',
  async (template) => {
    const { unmount, client } = await renderHome({ template })
    const hero = within(
      await screen.findByRole('region', { name: /Unified API Gateway for/ })
    )
    const diagram = within(
      hero.getByRole('figure', { name: 'Integration overview' })
    )
    const header = within(screen.getByRole('banner'))
    expect(header.getByText('Example Gateway')).toBeVisible()
    expect(diagram.getByText('Example Gateway')).toBeVisible()

    const siteTitle = 'Team Gateway for Multi-Model Applications'
    act(() =>
      useSystemConfigStore.getState().setConfig({ systemName: siteTitle })
    )
    expect(header.getByText(siteTitle)).toBeVisible()
    expect(diagram.getByText(siteTitle)).toHaveAttribute('title', siteTitle)
    expect(hero.getAllByText(siteTitle)).toHaveLength(1)
    expect(hero.queryByText('AI Gateway', { exact: true })).toBeNull()
    unmount()
    client.clear()
  }
)

test('signed-in users get dashboard actions and internal documentation stays in the app', async () => {
  const { unmount, client } = await renderHome({
    authenticated: true,
    template: 'aurora',
    docs: '/docs',
  })
  await screen.findByRole('heading', {
    level: 1,
    name: /Unified API Gateway for/,
  })
  const main = within(screen.getByRole('main'))
  expect(main.getByRole('link', { name: 'Get Started' })).toHaveAttribute(
    'href',
    '/dashboard'
  )
  for (const link of main.getAllByRole('link', { name: /Go to Dashboard/ })) {
    expect(link).toHaveAttribute('href', '/dashboard')
  }
  expect(
    main.getAllByRole('link', { name: /Read the documentation/ })[0]
  ).toHaveAttribute('href', '/docs')
  expect(
    main.getAllByRole('link', { name: /Read the documentation/ })[0]
  ).not.toHaveAttribute('target')
  unmount()
  client.clear()
})

test('an administrator-configured homepage URL still replaces the default landing page', async () => {
  const { unmount, client } = await renderHome({
    content: 'https://example.com/custom',
  })
  const frame = await screen.findByTitle('Custom Home Page')
  expect(frame).toHaveAttribute('src', 'https://example.com/custom')
  expect(frame).toHaveAttribute(
    'sandbox',
    'allow-forms allow-popups allow-popups-to-escape-sandbox allow-scripts allow-top-navigation-by-user-activation'
  )
  expect(
    screen.queryByRole('heading', { level: 1, name: /Unified API Gateway for/ })
  ).not.toBeInTheDocument()
  unmount()
  client.clear()
})

test('pausing the preview keeps the current protocol selected when opening its request', async () => {
  const user = userEvent.setup()
  const media = window.matchMedia('(prefers-reduced-motion: no-preference)')
  const motion = vi.spyOn(window, 'matchMedia').mockReturnValue(media)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    render(<ProtocolPreview template='atlas' />)
    act(() => vi.advanceTimersByTime(4000))
    await user.click(screen.getByRole('button', { name: 'Pause animations' }))
    act(() => vi.advanceTimersByTime(4000))
    await user.click(
      screen.getByRole('button', { name: /API request example · Claude/ })
    )
    expect(screen.getByRole('tabpanel')).toHaveTextContent('/v1/messages')
  } finally {
    motion.mockRestore()
    vi.useRealTimers()
  }
})

test('protocol examples switch with the keyboard and copy the selected complete request', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  render(<HeroTerminalDemo />)
  const openai = screen.getByRole('tab', { name: 'OpenAI' })
  expect(openai).toHaveAttribute('aria-selected', 'true')
  openai.focus()
  await user.keyboard('{ArrowRight}{Enter}')
  await waitFor(() =>
    expect(screen.getByRole('tab', { name: 'Responses' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
  )
  expect(screen.getByRole('tabpanel')).toHaveTextContent('/v1/responses')
  await user.click(screen.getByRole('tab', { name: 'Claude' }))
  const panel = screen.getByRole('tabpanel')
  expect(panel).toHaveTextContent('/v1/messages')
  expect(panel).toHaveTextContent('anthropic-version: 2023-06-01')
  await user.click(within(panel).getByRole('button', { name: 'Copy example' }))
  await waitFor(() => expect(copy).toHaveBeenCalled())
  const request = copy.mock.calls[0][0]
  expect(request).toContain(`curl "${window.location.origin}/v1/messages"`)
  expect(request).toContain('Content-Type: application/json')
  expect(request).toContain('x-api-key: $API_KEY')
  expect(request).toContain('\\\n')
  expect(JSON.parse(request.split("-d '")[1].slice(0, -1))).toEqual({
    model: 'your-model',
    max_tokens: 1024,
    messages: [{ role: 'user', content: 'Hello' }],
  })
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
  await user.click(screen.getByRole('tab', { name: 'Gemini' }))
  expect(screen.getByRole('tabpanel')).toHaveTextContent(
    '/v1beta/models/your-model:generateContent'
  )
})

test('homepage icon buttons preserve balanced padding and remain visible with reduced motion', async () => {
  const { unmount, client } = await renderHome({ template: 'aurora' })
  const title = await screen.findByRole('heading', {
    level: 1,
    name: /Unified API Gateway for/,
  })
  const hero = within(
    screen.getByRole('region', { name: /Unified API Gateway for/ })
  )
  expect(
    hero.queryByRole('button', { name: 'Pause animations' })
  ).not.toBeInTheDocument()
  for (const name of ['Get Started', 'Explore models']) {
    expect(hero.getByRole('link', { name })).toHaveClass(
      'p-4',
      name === 'Get Started'
        ? 'has-data-[icon=inline-end]:pr-4'
        : 'has-data-[icon=inline-start]:pl-4'
    )
  }
  const cta = within(
    screen.getByRole('region', {
      name: /Put AI to work for your business/,
    })
  )
  expect(cta.getByRole('link', { name: 'Get Started' })).toHaveClass(
    'px-7',
    'has-data-[icon=inline-end]:pr-7'
  )
  expect(title).toBeVisible()
  expect(hero.getByRole('figure')).toBeVisible()
  expect(cta.getByRole('link', { name: 'Get Started' })).toBeVisible()
  unmount()
  client.clear()
})

test('teams can check prices and availability before opening pilot guidance by keyboard', async () => {
  const user = userEvent.setup()
  const { unmount, client } = await renderHome({ template: 'aurora' })
  const team = within(
    await screen.findByRole('region', { name: 'AI access for teams' })
  )
  expect(
    team.getByRole('link', { name: 'Compare models and pricing' })
  ).toHaveAttribute('href', '/pricing')
  expect(
    team.getByRole('link', { name: 'Intelligence Monitor' })
  ).toHaveAttribute('href', '/site-status')
  const pilot = screen.getByRole('button', {
    name: 'How do I run a limited pilot?',
  })
  expect(pilot).toHaveAttribute('aria-expanded', 'false')
  pilot.focus()
  await user.keyboard('{Enter}')
  expect(
    await screen.findByText(/Create a separate key with an expiry date/)
  ).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'How can I estimate monthly costs?' })
  )
  expect(pilot).toHaveAttribute('aria-expanded', 'false')
  expect(
    await screen.findByText(/Run a sample of typical requests/)
  ).toBeVisible()
  unmount()
  client.clear()
})

test('visitors can switch scenes by keyboard and copy the matching media prompt', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const { unmount, client } = await renderHome({ template: 'aurora' })
  const workspace = within(
    await screen.findByRole('region', { name: 'Media workspace' })
  )
  workspace.getByRole('tab', { name: 'Alpine lake' }).focus()
  await user.keyboard('{ArrowRight}{Enter}')
  expect(
    await workspace.findByRole('img', { name: 'Desert sunrise' })
  ).toHaveAttribute('src', '/images/home/dunes.webp')
  await user.click(workspace.getByRole('tab', { name: 'Coastal city' }))
  const prompt = workspace.getByText(/An orange train crossing/)
  await user.click(workspace.getByRole('button', { name: 'Copy prompt' }))
  await waitFor(() => expect(copy).toHaveBeenCalledWith(prompt.textContent))
  unmount()
  client.clear()
})

test('visitors can expand API examples and use the configured footer navigation', async () => {
  const user = userEvent.setup()
  const { unmount, client } = await renderHome({ template: 'aurora' })
  const hero = within(
    await screen.findByRole('region', { name: /Unified API Gateway for/ })
  )
  await user.click(hero.getByRole('button', { name: 'Claude' }))
  expect(
    hero.getByRole('button', { name: 'Claude', pressed: true })
  ).toBeVisible()
  expect(
    hero.getByRole('button', { name: 'OpenAI', pressed: false })
  ).toBeVisible()
  const trigger = hero.getByRole('button', {
    name: /API request example · Claude/,
  })
  trigger.focus()
  await user.keyboard('{Enter}')
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByRole('tab', { name: 'Claude' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(dialog.getByRole('tabpanel')).toHaveTextContent('/v1/messages')
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  const apiSection = screen.getByRole('region', { name: 'Multi-model APIs' })
  expect(
    screen.getByRole('link', { name: 'View API example' })
  ).toHaveAttribute('href', `#${apiSection.id}`)
  const example = within(apiSection)
  expect(example.getByRole('tabpanel')).toHaveTextContent(
    '/v1/chat/completions'
  )
  await user.click(example.getByRole('tab', { name: 'Gemini' }))
  expect(example.getByRole('tabpanel')).toHaveTextContent(
    '/v1beta/models/your-model:generateContent'
  )
  const footer = within(screen.getByRole('contentinfo'))
  const mediaLink = footer.getByRole('link', { name: 'Media workspace' })
  expect(mediaLink).toHaveAttribute('href', 'https://image.xingsuanzc.top')
  expect(mediaLink).toHaveAttribute('target', '_blank')
  expect(mediaLink).toHaveAttribute('rel', 'noopener noreferrer')
  expect(footer.getByRole('link', { name: 'Model Square' })).toHaveAttribute(
    'href',
    '/pricing'
  )
  expect(
    footer.getByRole('link', { name: 'Read the documentation' })
  ).toHaveAttribute('href', 'https://example.com/docs')
  expect(footer.getByRole('link', { name: 'New API' })).toHaveAttribute(
    'href',
    'https://github.com/QuantumNous/new-api'
  )
  unmount()
  client.clear()
})

test.each(['', 'https://example.com/custom'])(
  'loading remains accessible until homepage configuration resolves (%s)',
  async (content) => {
    let finishLoading!: () => void
    const waitForContent = new Promise<void>((resolve) => {
      finishLoading = resolve
    })
    const { unmount, client } = await renderHome({
      content,
      waitForContent,
      template: 'aurora',
    })
    const loading = screen.getByRole('progressbar', { name: 'Loading...' })
    expect(loading).toBeVisible()
    expect(loading).not.toHaveAttribute('aria-valuenow')
    const stack = loading.querySelector('.app-loading-mark')
    expect(stack).toHaveAttribute('aria-hidden', 'true')
    expect(stack?.querySelectorAll('.app-loading-layer')).toHaveLength(3)
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
    await act(async () => {
      finishLoading()
    })
    if (content) {
      expect(await screen.findByTitle('Custom Home Page')).toHaveAttribute(
        'src',
        content
      )
      expect(
        screen.queryByRole('heading', { level: 1 })
      ).not.toBeInTheDocument()
    } else {
      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: /Unified API Gateway for/,
        })
      ).toBeVisible()
    }
    expect(
      screen.queryByRole('progressbar', { name: 'Loading...' })
    ).not.toBeInTheDocument()
    unmount()
    client.clear()
  }
)

test('homepage remounts reuse resolved content without replaying full-page loading or repeating the request', async () => {
  const first = await renderHome({ template: 'aurora' })
  await screen.findByRole('heading', {
    level: 1,
    name: /Unified API Gateway for/,
  })
  first.unmount()
  const second = await renderHome({ client: first.client })
  expect(
    screen.queryByRole('progressbar', { name: 'Loading...' })
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('heading', { level: 1, name: /Unified API Gateway for/ })
  ).toBeVisible()
  expect(
    vi
      .mocked(api.get)
      .mock.calls.filter(([url]) => url === '/api/home_page_content')
  ).toHaveLength(1)
  second.unmount()
  first.client.clear()
})
