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
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { buildMessagesPayload } from '../../playground/lib/streaming/stream-utils'
import { AnimationDetails } from '../components/animation-details'
import { AnimationGallery, MyAnimations } from '../components/animation-gallery'
import { VideoStudio } from '../index'
import type { PublishedAnimation } from '../types'

const captureKeyframes = vi.hoisted(() => vi.fn())
vi.mock('../lib/keyframes', () => ({ captureKeyframes }))

const streamProtocol = vi.hoisted(() => vi.fn())
const playgroundApi = vi.hoisted(() => ({
  getUserGroups: vi.fn(),
  getUserModels: vi.fn(),
  sendStreamRequest: vi.fn(),
  stopStream: vi.fn(),
}))

const galleryApi = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: galleryApi }))

vi.mock('../../playground/api', () => playgroundApi)
vi.mock('../../playground/hooks/use-stream-request', () => ({
  createPlaygroundStream: (protocol: string) => {
    streamProtocol(protocol)
    return playgroundApi
  },
}))
vi.mock('@/components/model-group-selector', () => ({
  ModelGroupSelector: () => <div aria-label='Selected model' role='group' />,
}))

afterEach(() => vi.unstubAllGlobals())

beforeEach(() => {
  streamProtocol.mockClear()
  captureKeyframes.mockReset()
  galleryApi.get.mockReset()
  playgroundApi.sendStreamRequest.mockReset()
  playgroundApi.stopStream.mockReset()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  playgroundApi.getUserGroups.mockResolvedValue([
    { label: 'default', value: 'default', ratio: 1 },
  ])
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'claude-opus-5-5', value: 'claude-opus-5-5' },
  ])
  playgroundApi.sendStreamRequest.mockImplementation(
    streamCode(
      '// video-spec: {"durationSeconds":8,"fps":30,"width":1280,"height":720}\nfunction renderFrame(ctx, time, width, height) { ctx.fillRect(0, 0, width, height); }'
    )
  )
})

function streamCode(content: string) {
  return async (
    _request: unknown,
    update: (type: string, chunk: string) => void,
    complete: () => void
  ) => {
    update('content', content)
    complete()
  }
}

function renderStudio(autoGuide = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  const studio = (userId = 1) => (
    <QueryClientProvider client={queryClient}>
      <VideoStudio
        key={userId}
        userId={userId}
        onShowWorks={vi.fn()}
        autoGuide={autoGuide}
      />
    </QueryClientProvider>
  )
  const view = render(studio())
  return { view, studio, queryClient }
}

it('walks through the studio without generating anything and remembers completion per user', async () => {
  localStorage.clear()
  const user = userEvent.setup()
  const { view, studio } = renderStudio(true)
  const guide = await screen.findByRole('dialog', { name: 'Create animation' })
  const click = (name: string) =>
    user.click(within(guide).getByRole('button', { name }))
  expect(within(guide).getByRole('button', { name: 'Previous' })).toBeDisabled()
  await click('Next')
  expect(guide).toHaveAccessibleName('Text model')
  await click('Previous')
  expect(guide).toHaveAccessibleName('Create animation')
  for (const name of [
    'Text model',
    'Reasoning level',
    'Generate preview',
    'Preview',
    'My animations',
  ]) {
    await click('Next')
    expect(guide).toHaveAccessibleName(name)
  }
  await click('Done')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(playgroundApi.sendStreamRequest).not.toHaveBeenCalled()
  view.rerender(<div />)
  view.rerender(studio())
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(studio(2))
  expect(
    await screen.findByRole('dialog', { name: 'Create animation' })
  ).toBeVisible()
})

it('keeps the guide centered when the highlighted control moves without resizing', async () => {
  const user = userEvent.setup()
  renderStudio()
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  const bounds = vi
    .spyOn(effort, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(200, 308, 120, 40))
  await user.click(screen.getByRole('button', { name: 'Quick tour' }))
  const guide = within(await screen.findByRole('dialog'))
  await user.click(guide.getByRole('button', { name: 'Next' }))
  await user.click(guide.getByRole('button', { name: 'Next' }))
  const highlight = document.querySelector(
    '[data-slot="studio-guide-highlight"]'
  )
  expect(highlight).toHaveStyle({
    left: '195px',
    top: '303px',
    width: '130px',
    height: '50px',
  })
  bounds.mockReturnValue(new DOMRect(188, 300, 120, 40))
  await waitFor(() =>
    expect(highlight).toHaveStyle({ left: '183px', top: '295px' })
  )
  await user.keyboard('{Escape}')
  expect(highlight).not.toBeInTheDocument()
})

it('lets users skip and reopen the tour without replacing their prompt', async () => {
  localStorage.clear()
  const user = userEvent.setup()
  const { view, studio } = renderStudio(true)
  await user.click(await screen.findByRole('button', { name: 'Skip tour' }))
  view.rerender(<div />)
  view.rerender(studio())
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.type(screen.getByRole('textbox'), 'A wave')
  await user.click(screen.getByRole('button', { name: 'Quick tour' }))
  expect(
    await screen.findByRole('dialog', { name: 'Create animation' })
  ).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('textbox')).toHaveValue('A wave')
})

it('previews the 30-second ECLIPSE sample with music and scenes before any model call', async () => {
  const user = userEvent.setup()
  renderStudio()
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  if (!frame.contentWindow) throw new Error('Sandbox did not mount')
  const post = vi.spyOn(frame.contentWindow, 'postMessage')
  const send = (type: string) =>
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: {
          source: 'video-studio-sandbox',
          type,
          compileId: 1,
          audio: true,
        },
      })
    )
  send('ready')
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'compile',
      spec: expect.objectContaining({
        durationSeconds: 30,
        fps: 24,
        audio: true,
      }),
      code: expect.stringContaining('function composeAudio'),
    }),
    '*'
  )
  send('preview-ready')
  expect(screen.getByText(/ECLIPSE/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Listen' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: /Supernova/ }))
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'preview', offset: 20 }),
    '*'
  )
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  expect(screen.getByRole('textbox')).toHaveProperty(
    'value',
    expect.stringContaining('ECLIPSE')
  )
  expect(playgroundApi.sendStreamRequest).not.toHaveBeenCalled()
})

it('pauses the sandbox, seeks while paused and resumes at the selected time', async () => {
  const user = userEvent.setup()
  renderStudio()
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  if (!frame.contentWindow) throw new Error('Sandbox did not mount')
  const post = vi.spyOn(frame.contentWindow, 'postMessage')
  const send = (type: string, time = 0, compileId = 1) =>
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: {
          source: 'video-studio-sandbox',
          type,
          compileId,
          time,
          audio: true,
        },
      })
    )
  send('ready')
  send('preview-ready')
  send('playback-time', 12)
  send('playback-time', 28, 0)
  expect(screen.getByText('00:12')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Pause' }))
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'preview', playing: false }),
    '*'
  )
  const seek = screen.getByRole('slider', { name: 'Playback position' })
  seek.focus()
  await user.keyboard('{Home}')
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'preview', offset: 0, playing: false }),
    '*'
  )
  await user.click(screen.getByRole('button', { name: 'Play' }))
  expect(post).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: 'preview',
      offset: undefined,
      playing: true,
    }),
    '*'
  )
  send('preview-error')
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  expect(screen.getByTitle('Animated storyboard preview')).not.toBe(frame)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(playgroundApi.sendStreamRequest).not.toHaveBeenCalled()
})

it('skips an image-only first group when selecting the initial text model', async () => {
  playgroundApi.getUserGroups.mockResolvedValueOnce([
    { label: 'Images', value: 'images' },
    { label: 'Chat', value: 'chat' },
  ])
  playgroundApi.getUserModels.mockImplementation(async (group: string) =>
    group === 'images'
      ? [{ label: 'gpt-image-2', value: 'gpt-image-2' }]
      : [{ label: 'text', value: 'custom-chat' }]
  )
  const user = userEvent.setup()
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  const generate = screen.getByRole('button', { name: 'Generate preview' })
  await waitFor(() => expect(generate).toBeEnabled())
  await user.click(generate)
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledWith(
    expect.objectContaining({ group: 'chat', model: 'custom-chat' }),
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
    expect.any(Function)
  )
})

it('replaces the sample with the submitted task until its first local frame is ready', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  const prompt = 'A short introduction'
  await user.type(screen.getByRole('textbox'), prompt)
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(screen.getByRole('status')).toHaveTextContent('Planning scenes…')
  expect(screen.getByRole('status')).toHaveTextContent(prompt)
  expect(
    playgroundApi.sendStreamRequest.mock.calls[0][0].messages[0].content
  ).toContain(
    'Make one concise design decision, then write the requested file immediately.'
  )
  expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(
    'Storyboard'
  )
  expect(
    screen.queryByTitle('Animated storyboard preview')
  ).not.toBeInTheDocument()
  expect(screen.queryByText(/ECLIPSE/)).not.toBeInTheDocument()
  expect(
    screen.queryByRole('group', { name: 'Storyboard' })
  ).not.toBeInTheDocument()
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  act(() => update('reasoning', 'internal text'))
  expect(await screen.findByText('Thinking...')).toBeVisible()
  expect(screen.getByText('13 characters received')).toBeVisible()
  expect(screen.queryByText(/internal text/)).not.toBeInTheDocument()
  const header = '// video-spec: {"durationSeconds":15,"fps":24,"width":1280,'
  act(() => update('content', header))
  expect(
    await screen.findByText(`${header.length} characters received`)
  ).toBeVisible()
  expect(screen.getByText('shared.js')).toBeVisible()
  expect(screen.getByText(header)).toBeVisible()
  expect(screen.queryByText('Thinking...')).not.toBeInTheDocument()
  act(() => {
    update(
      'content',
      '"height":720,"audio":true,"scenes":[{"start":0,"title":"Opening"},{"start":5,"title":"Reveal"}]}\nfunction renderFrame(ctx,time,width,height){\n// scene 2\nctx.save()'
    )
  })
  const scene = await screen.findByRole('button', { name: /Reveal/ })
  expect(scene.closest('button')).toHaveAttribute('aria-current', 'step')
  expect(screen.getByText('Opening')).toBeVisible()
  expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(
    'Code'
  )
  expect(screen.getByRole('status')).toHaveTextContent('Reveal')
  expect(screen.queryByText(/internal text/)).not.toBeInTheDocument()
  expect(
    screen.queryByTitle('Animated storyboard preview')
  ).not.toBeInTheDocument()
  act(() => update('content', '}\nfunction composeAudio(note,duration){'))
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(
      'Writing the soundtrack…'
    )
  )
  expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(
    'Audio'
  )
  expect(screen.getByRole('status')).not.toHaveTextContent('Reveal')
  act(() => {
    update('content', 'note("bell",0,1,440)}')
    complete()
  })
  const frame = (await screen.findByTitle(
    'Animated storyboard preview'
  )) as HTMLIFrameElement
  expect(screen.getByRole('status')).toHaveTextContent('Generating preview…')
  for (const type of ['ready', 'preview-ready']) {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: {
          source: 'video-studio-sandbox',
          type,
          compileId: 1,
          audio: true,
        },
      })
    )
  }
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
  expect(screen.queryByText(/ECLIPSE/)).not.toBeInTheDocument()
})

it('shows the current file wait across navigation until Claude sends code and resets for each scene', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":3,"title":"Noon"}]}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockResolvedValue(undefined)
  const { view, studio } = renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/01.js')
  expect(screen.queryByText('0 characters received')).not.toBeInTheDocument()
  expect(screen.getByText('Waiting for a response…')).toBeVisible()
  const [, write, done, , activity] =
    playgroundApi.sendStreamRequest.mock.calls[1]
  act(() => activity('connected'))
  expect(screen.getByText('Connected. Waiting for code…')).toBeVisible()
  act(() => activity('thinking'))
  expect(screen.getByRole('status')).toHaveTextContent('Thinking...')
  vi.useFakeTimers()
  try {
    view.rerender(<div>Gallery</div>)
    vi.setSystemTime(Date.now() + 692000)
    view.rerender(studio())
    expect(screen.getByText(/11m /)).toBeVisible()
    act(() => write('content', 'function renderScene(ctx){'))
    await act(async () => vi.advanceTimersByTimeAsync(101))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Writing animation code…'
    )
    expect(screen.queryByText(/11m /)).not.toBeInTheDocument()
    await act(async () => {
      write('content', 'ctx.fill()}')
      done()
    })
    expect(screen.getByText('scenes/02.js')).toBeVisible()
    expect(screen.getByText('Waiting for a response…')).toBeVisible()
    expect(screen.queryByText(/11m /)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps a long prompt on one line and shows only the two steps for silent animation', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  const prompt = 'A silent sunrise over the mountains. '.repeat(20).trim()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: prompt } })
  const generate = screen.getByRole('button', { name: 'Generate preview' })
  await waitFor(() => expect(generate).toBeEnabled())
  await user.click(generate)
  expect(screen.getByRole('status')).toHaveClass('text-center')
  expect(screen.getByText(prompt, { selector: 'p' })).toHaveClass('truncate')
  const [, update] = playgroundApi.sendStreamRequest.mock.calls[0]
  act(() =>
    update(
      'content',
      '// video-spec: {"durationSeconds":8,"fps":24,"width":1280,"height":720,"audio":false}\nfunction renderFrame('
    )
  )
  await screen.findByText('Writing animation code…')
  expect(screen.getByRole('list')).toHaveClass('flex', 'justify-center')
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(
    'Code'
  )
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
})

it('can cancel after returning to the studio and ignores a late response', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  const { view, studio } = renderStudio()
  await user.type(screen.getByRole('textbox'), 'Introduce me')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(screen.getByRole('button', { name: 'My animations' })).toBeEnabled()
  view.rerender(<div>Dashboard</div>)
  view.rerender(studio())
  expect(playgroundApi.stopStream).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(playgroundApi.stopStream).toHaveBeenCalled()
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  act(() => {
    update('content', 'late response')
    complete()
  })
  expect(await screen.findByText(/ECLIPSE/)).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Generate preview' })).toBeEnabled()
})

it('stacks the editor and preview on small screens and gives the desktop preview more space', () => {
  renderStudio()
  const editor = screen.getByRole('textbox')
  const preview = screen.getByTitle('Animated storyboard preview')
  const workspace = screen.getByRole('region', { name: 'Animation workspace' })
  expect(workspace).toContainElement(preview)
  expect(workspace).toHaveClass(
    'lg:grid-cols-[minmax(20rem,0.72fr)_minmax(0,1.28fr)]',
    'xl:grid-cols-[minmax(24rem,0.72fr)_minmax(0,1.28fr)]',
    'flex-1'
  )
  expect(workspace).not.toHaveClass('rounded-2xl', 'border')
  expect(workspace?.className).not.toMatch(/(?:^|\s)(?:sm:|md:)?grid-cols-/)
  expect(editor).toHaveClass('lg:min-h-36', 'rounded-xl')
  const player = screen.getByRole('group', { name: 'Video player' })
  expect(player).toContainElement(preview)
  expect(player).toContainElement(
    screen.getByRole('slider', { name: 'Playback position' })
  )
})

it('sends the prompt to the selected text model and uses a sandboxed preview frame', async () => {
  const user = userEvent.setup()
  renderStudio()

  expect(
    screen.queryByRole('button', { name: 'Download' })
  ).not.toBeInTheDocument()

  expect(screen.getByRole('heading', { name: 'Code Animation' })).toBeVisible()
  expect(screen.getByText('Sample animation preview')).toBeVisible()
  const prompt = await screen.findByRole('textbox', {
    name: 'What should the video show?',
  })
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  expect(effort).toHaveTextContent('Low')
  await user.click(effort)
  expect(screen.getAllByRole('option').map((item) => item.textContent)).toEqual(
    ['Low', 'Medium', 'High', 'Extra high', 'Max']
  )
  await user.keyboard('{Escape}')
  expect(prompt).toHaveClass('field-sizing-fixed', 'resize-y')
  await user.type(prompt, 'A silver shape unfolds into a luminous flower.')

  const previewFrame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  expect(previewFrame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(previewFrame.getAttribute('srcdoc')).toContain("connect-src 'none'")

  await user.click(screen.getByRole('button', { name: 'Generate preview' }))

  await waitFor(() => {
    expect(playgroundApi.sendStreamRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-opus-5-5',
        group: 'default',
        stream: true,
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            content: 'A silver shape unfolds into a luminous flower.',
          }),
        ]),
      }),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function)
    )
  })

  expect(playgroundApi.sendStreamRequest.mock.calls[0][0]).toHaveProperty(
    'reasoning_effort',
    'low'
  )
  const systemPrompt =
    playgroundApi.sendStreamRequest.mock.calls[0][0].messages[0].content
  expect(systemPrompt).toContain(
    'Do not assume a motion-graphics portfolio style or any other aesthetic'
  )
  expect(systemPrompt).not.toContain('15-second')

  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  expect(await screen.findByRole('button', { name: 'Download' })).toBeVisible()
  expect(screen.queryByText('Sample animation preview')).not.toBeInTheDocument()
})

it.each(['claude-fable-5', 'gpt-6.3-astra'])(
  'sends the highest selectable reasoning effort for %s and shows it on the work',
  async (model) => {
    const user = userEvent.setup()
    playgroundApi.getUserModels.mockResolvedValue([
      { label: model, value: model },
    ])
    renderStudio()
    await user.click(screen.getByRole('button', { name: 'Try an example' }))
    await user.click(screen.getByRole('combobox', { name: 'Reasoning level' }))
    expect(screen.getAllByRole('option')).toHaveLength(5)
    await user.click(screen.getByRole('option', { name: 'Max' }))
    await user.click(screen.getByRole('button', { name: 'Generate preview' }))
    await screen.findByRole('button', { name: 'Show generated code' })
    expect(playgroundApi.sendStreamRequest.mock.calls[0][0]).toMatchObject({
      model,
      reasoning_effort: 'max',
    })
    expect(
      screen.getByRole('group', { name: 'Video player' })
    ).toHaveTextContent('Max')
  }
)

it.each([
  ['openai/GPT-6.3-astra', 'responses'],
  ['anthropic/claude-opus-5-6', 'messages'],
  ['custom-other', 'chat'],
])(
  'selects the native protocol for %s without changing the model ID',
  async (model, protocol) => {
    playgroundApi.getUserModels.mockResolvedValue([
      { label: model, value: model },
    ])
    renderStudio()
    fireEvent.click(screen.getByRole('button', { name: 'Try an example' }))
    const generate = screen.getByRole('button', { name: 'Generate preview' })
    await waitFor(() => expect(generate).toBeEnabled())
    fireEvent.click(generate)
    await waitFor(() =>
      expect(streamProtocol).toHaveBeenCalledExactlyOnceWith(protocol)
    )
    const request = playgroundApi.sendStreamRequest.mock.calls[0][0]
    expect(request.model).toBe(model)
    expect(request).not.toHaveProperty('protocol')
  }
)

it('overrides automatic routing for an alias and resets the retry when switching protocol', async () => {
  const user = userEvent.setup()
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'custom', value: 'custom' },
  ])
  playgroundApi.sendStreamRequest.mockImplementationOnce(
    (_request, _update, _complete, fail) => fail('HTTP 504')
  )
  renderStudio()
  await user.click(screen.getByRole('checkbox', { name: /Auto-recover/ }))
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  const protocol = screen.getByRole('combobox', { name: 'API protocol' })
  await user.click(protocol)
  await user.click(
    await screen.findByRole('option', { name: 'Anthropic Messages' })
  )
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(streamProtocol).toHaveBeenLastCalledWith('messages')
  await screen.findByRole('button', { name: /Retry from/ })
  await user.click(protocol)
  await user.click(
    await screen.findByRole('option', { name: 'OpenAI Responses' })
  )
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(streamProtocol).toHaveBeenLastCalledWith('responses')
})

it('keeps the submitted group, model and reasoning effort on the work when the next settings change', async () => {
  const user = userEvent.setup()
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const player = await screen.findByRole('group', { name: 'Video player' })
  expect(playgroundApi.sendStreamRequest.mock.calls[0][0]).toMatchObject({
    group: 'default',
    model: 'claude-opus-5-5',
    reasoning_effort: 'high',
  })
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'Low' }))
  expect(effort).toHaveTextContent('Low')
  expect(player).toHaveTextContent('default')
  expect(player).toHaveTextContent('claude-opus-5-5')
  expect(player).toHaveTextContent('High')
  await user.click(screen.getByRole('button', { name: 'Revise animation' }))
  await user.type(screen.getByRole('textbox'), 'More color')
  await user.click(screen.getByRole('button', { name: 'Apply changes' }))
  expect(
    playgroundApi.sendStreamRequest.mock.calls[1][0].reasoning_effort
  ).toBe('low')
  expect(screen.getByRole('group', { name: 'Video player' })).toHaveTextContent(
    'Low'
  )
})

it.each(['', 'Night sky'])(
  'sends the source and prompt for review only after confirmation with title %j and shows pending status',
  async (inputTitle) => {
    const user = userEvent.setup()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:gallery-upload')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const download = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    galleryApi.get.mockResolvedValue({
      data: { success: true, data: { id: 5, review_status: 'pending' } },
    })
    galleryApi.post.mockResolvedValue({
      data: { success: true, data: { id: 5 } },
    })
    renderStudio()
    expect(
      screen.queryByRole('button', { name: 'Publish to gallery' })
    ).toBeNull()
    const prompt = `${'镜头缓慢推进，保留环境音。\n'.repeat(100)}最后淡出。`
    const input = screen.getByRole('textbox')
    await user.click(input)
    await user.paste(prompt)
    expect(input).toHaveValue(prompt)
    await user.click(screen.getByRole('button', { name: 'Generate preview' }))
    expect(
      playgroundApi.sendStreamRequest.mock.calls[0][0].messages
    ).toContainEqual(expect.objectContaining({ role: 'user', content: prompt }))
    const frame = screen.getByTitle(
      'Animated storyboard preview'
    ) as HTMLIFrameElement
    const send = (data: Record<string, unknown>) =>
      fireEvent(
        window,
        new MessageEvent('message', {
          origin: 'null',
          source: frame.contentWindow,
          data: { source: 'video-studio-sandbox', compileId: 1, ...data },
        })
      )
    send({ type: 'ready' })
    send({ type: 'preview-ready' })
    expect(galleryApi.post).not.toHaveBeenCalled()
    if (!frame.contentWindow) throw new Error('Missing preview')
    const studioPost = vi.spyOn(frame.contentWindow, 'postMessage')
    await user.click(screen.getByRole('button', { name: 'Publish to gallery' }))
    expect(studioPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'render', bitrate: 6_912_000 }),
      '*'
    )
    expect(
      screen.queryByRole('dialog', { name: 'Publish to gallery' })
    ).toBeNull()
    send({
      type: 'render-complete',
      renderId: 1,
      blob: new Blob(['video'], { type: 'video/mp4' }),
    })
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Publish to gallery' })
    )
    expect(download).not.toHaveBeenCalled()
    expect(galleryApi.post).not.toHaveBeenCalled()
    const title = dialog.getByRole('textbox')
    expect(title).toHaveValue('')
    expect(title).toHaveAttribute('placeholder', 'Optional')
    if (inputTitle) await user.type(title, inputTitle)
    await user.click(dialog.getByRole('button', { name: 'Submit for review' }))
    expect(await screen.findByText('Pending review')).toBeVisible()
    const [url, form] = galleryApi.post.mock.calls[0]
    expect(url).toBe('/api/animation-gallery')
    expect([...form.keys()].sort()).toEqual([
      'effort',
      'group',
      'model',
      'project',
      'title',
      'video',
    ])
    expect(form.get('video')).toBeInstanceOf(Blob)
    expect(JSON.parse(form.get('project'))).toEqual({
      prompt,
      files: [
        {
          path: 'animation.js',
          code: expect.stringContaining('function renderFrame'),
        },
      ],
    })
    expect(form.get('title')).toBe(inputTitle)
    expect(form.get('model')).toBe('claude-opus-5-5')
    expect(form.get('effort')).toBe('low')
  }
)

it('keeps management in the studio and lets authors hide and restore a work without uploading again', async () => {
  const user = userEvent.setup()
  const item: PublishedAnimation = {
    review_status: 'approved',
    unpublished_at: null,
    id: 8,
    title: '',
    model: 'test-model',
    group: 'chat',
    effort: 'high',
    cover: 'data:image/jpeg;base64,YWJj',
    created_at: 10,
    mine: false,
    local_render: true,
  }
  const response = (items: PublishedAnimation[]) => ({
    data: { success: true, data: { items, total: items.length } },
  })
  const owned = {
    ...item,
    id: 9,
    local_render: false,
    title: 'Sea',
    mine: true,
    unpublished_at: null,
  }
  const project = {
    prompt: 'Move the light across the scene',
    files: [
      {
        path: 'project.json',
        code: JSON.stringify({
          durationSeconds: 2,
          fps: 24,
          width: 960,
          height: 540,
          audio: false,
          scenes: [{ start: 0, title: 'Light' }],
        }),
      },
      {
        path: 'shared.js',
        code: 'function createShared() { return {} }\nexport { createShared }',
      },
      {
        path: 'scenes/01.js',
        code: 'function renderScene(ctx, time, width, height) {}\nexport { renderScene }',
      },
    ],
  }
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:hover')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  galleryApi.get
    .mockResolvedValueOnce(response([item, owned]))
    .mockResolvedValueOnce({ data: { success: true, data: project } })
    .mockResolvedValueOnce({
      data: new Blob(['preview'], { type: 'video/mp4' }),
    })
    .mockResolvedValueOnce(response([owned]))
    .mockResolvedValueOnce(response([{ ...owned, unpublished_at: 123 }]))
    .mockResolvedValue(response([{ ...owned, review_status: 'pending' }]))
  galleryApi.post.mockResolvedValue({ data: { success: true } })
  galleryApi.delete.mockResolvedValue({ data: { success: true } })
  const root = createRootRoute()
  const route = createRoute({
    getParentRoute: () => root,
    path: '/animation-gallery',
    component: () => <AnimationGallery userId={1} />,
  })
  const studio = createRoute({
    getParentRoute: () => root,
    path: '/video-studio',
    component: () => <MyAnimations userId={1} />,
  })
  const router = createRouter({
    routeTree: root.addChildren([route, studio]),
    history: createMemoryHistory({ initialEntries: ['/animation-gallery'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  expect(
    await screen.findByRole('main', { name: 'Animation gallery' })
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('heading', { name: 'Animation gallery' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Create animation' })
  ).not.toBeInTheDocument()
  const skyLink = await screen.findByRole('link', { name: 'Untitled #8' })
  expect(skyLink).toHaveAttribute('href', '/animation-gallery?work=8')
  await user.hover(skyLink)
  expect(galleryApi.get).not.toHaveBeenCalledWith(
    '/api/animation-gallery/8/project',
    expect.anything()
  )
  expect(document.querySelector('iframe')).toBeNull()
  const run = screen.getAllByRole('button', { name: 'Run code locally' })[0]
  fireEvent.click(run)
  const preview = await waitFor(() => {
    const frame = document.querySelector('iframe')
    expect(frame).toBeInTheDocument()
    return frame
  })
  expect(preview).toHaveAttribute('sandbox', 'allow-scripts')
  expect(preview).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(preview?.getAttribute('srcdoc')).toContain("connect-src 'none'")
  expect(galleryApi.get.mock.calls[1][0]).toBe(
    '/api/animation-gallery/8/project'
  )
  await user.unhover(skyLink)
  const seaLink = screen.getByRole('link', { name: 'Sea' })
  await user.hover(seaLink)
  await waitFor(() =>
    expect(document.querySelector('video')).toHaveAttribute('src', 'blob:hover')
  )
  expect(galleryApi.get).toHaveBeenCalledWith(
    '/api/animation-gallery/9/video',
    expect.objectContaining({
      params: { mine: false, review: false, preview: true },
    })
  )
  expect(document.querySelector('video')?.muted).toBe(true)
  await user.unhover(seaLink)
  expect(revoke).toHaveBeenCalledWith('blob:hover')
  expect(document.querySelector('iframe')).not.toBeInTheDocument()
  expect(screen.getAllByText('High')).toHaveLength(2)
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Unpublish' })).toBeNull()
  expect(galleryApi.get.mock.calls[0][1].params.mine).toBe(false)
  await act(() =>
    router.navigate({ to: '/video-studio', search: { works: true } })
  )
  expect(
    await screen.findByRole('dialog', { name: 'My animations' })
  ).toBeVisible()
  expect(await screen.findByRole('link', { name: 'Sea' })).toHaveAttribute(
    'href',
    '/video-studio?works=true&work=9'
  )
  const row = within(screen.getByRole('listitem'))
  expect(row.getByText('Published')).toBeVisible()
  expect(row.getByText('test-model')).toBeVisible()
  expect(row.getByText('High')).toBeVisible()
  expect(galleryApi.get.mock.calls[3][1].params.mine).toBe(true)
  expect(screen.queryByRole('link', { name: 'Sky' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Unpublish' }))
  const confirmation = within(await screen.findByRole('alertdialog'))
  expect(galleryApi.delete).not.toHaveBeenCalled()
  await user.click(confirmation.getByRole('button', { name: 'Unpublish' }))
  expect(galleryApi.delete).toHaveBeenCalledWith('/api/animation-gallery/9')
  expect(await screen.findByText('Unpublished')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Republish' }))
  const publishAgain = within(await screen.findByRole('alertdialog'))
  expect(galleryApi.post).not.toHaveBeenCalled()
  await user.click(publishAgain.getByRole('button', { name: 'Republish' }))
  expect(galleryApi.post).toHaveBeenCalledWith(
    '/api/animation-gallery/9/publish'
  )
  expect(await screen.findByText('Pending review')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Withdraw' })).toBeVisible()
  await user.click(row.getByRole('button', { name: 'Delete' }))
  const remove = within(await screen.findByRole('alertdialog'))
  expect(remove.getByText('Sea')).toBeVisible()
  await user.click(remove.getByRole('button', { name: 'Cancel' }))
  expect(galleryApi.delete).not.toHaveBeenCalledWith(
    '/api/animation-gallery/9/permanent'
  )
  await user.click(row.getByRole('button', { name: 'Delete' }))
  galleryApi.delete.mockResolvedValueOnce({ data: { success: false } })
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Delete permanently',
    })
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not delete the animation.'
  )
  galleryApi.get.mockResolvedValue(response([]))
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Delete permanently',
    })
  )
  expect(await screen.findByText('No animations yet')).toBeVisible()
  expect(galleryApi.delete).toHaveBeenCalledWith(
    '/api/animation-gallery/9/permanent'
  )
  expect(playgroundApi.getUserModels).not.toHaveBeenCalled()
  expect(playgroundApi.sendStreamRequest).not.toHaveBeenCalled()
})

it('only sends keyframes after consent, reviews the rendered revision and lets the author undo it', async () => {
  const user = userEvent.setup()
  const shared =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}\nfunction createShared(){return {}}'
  for (const file of [
    shared,
    'function renderScene(){ /* dawn */ }',
    'function renderScene(){ /* sun */ }',
    'function renderScene(){ /* revised */ }',
    'KEEP',
  ]) {
    playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(file))
  }
  captureKeyframes
    .mockResolvedValueOnce([{ time: 3, url: 'data:image/jpeg;base64,AA==' }])
    .mockResolvedValueOnce([{ time: 3, url: 'data:image/jpeg;base64,AQ==' }])
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const frame = (await screen.findByTitle(
    'Animated storyboard preview'
  )) as HTMLIFrameElement
  for (const type of ['ready', 'preview-ready']) {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: { source: 'video-studio-sandbox', type, compileId: 1 },
      })
    )
  }
  await user.click(screen.getByRole('button', { name: /Sun/ }))
  await user.click(screen.getByRole('button', { name: 'Optimize scene' }))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  expect(captureKeyframes).not.toHaveBeenCalled()
  await user.click(dialog.getByRole('button', { name: 'Continue' }))
  const undo = await screen.findByRole('button', { name: 'Undo changes' })
  expect(captureKeyframes).toHaveBeenCalledTimes(2)
  expect(captureKeyframes.mock.calls[1][0].files.scenes[1]).toContain('revised')
  const [original, revised] = playgroundApi.sendStreamRequest.mock.calls
    .slice(3)
    .map(([payload]) => JSON.stringify(payload.messages))
  expect(original).toContain('data:image/jpeg;base64,AA==')
  expect(original).toContain('/* sun */')
  expect(original).not.toContain('/* dawn */')
  expect(revised).toContain('data:image/jpeg;base64,AQ==')
  expect(revised).toContain('/* revised */')
  await user.click(undo)
  expect(screen.queryByRole('button', { name: 'Undo changes' })).toBeNull()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(5)
})

it('previews 4K at 1080p and downloads a selected resolution and frame rate without regenerating', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockImplementationOnce(
    streamCode(
      '// video-spec: {"durationSeconds":8,"fps":60,"width":3840,"height":2160}\nfunction renderFrame(ctx,time,width,height){}'
    )
  )
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const frame = (await screen.findByTitle(
    'Animated storyboard preview'
  )) as HTMLIFrameElement
  if (!frame.contentWindow) throw new Error('Sandbox did not mount')
  const post = vi.spyOn(frame.contentWindow, 'postMessage')
  for (const type of ['ready', 'preview-ready']) {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: { source: 'video-studio-sandbox', type, compileId: 1 },
      })
    )
  }
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'compile',
      spec: expect.objectContaining({ width: 1920, height: 1080 }),
    }),
    '*'
  )
  await user.click(screen.getByRole('button', { name: 'Download settings' }))
  await user.click(screen.getByRole('combobox', { name: 'Resolution' }))
  await user.click(await screen.findByRole('option', { name: /2K/ }))
  await user.click(screen.getByRole('combobox', { name: 'Frame rate' }))
  await user.click(await screen.findByRole('option', { name: /30 fps/ }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Download' }))
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'render',
      spec: expect.objectContaining({ width: 2560, height: 1440, fps: 30 }),
    }),
    '*'
  )
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
})

it('replaces the preview with one playable file and restores the preview on a new generation', async () => {
  const user = userEvent.setup()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:studio-file')
  const download = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {})
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  playgroundApi.sendStreamRequest.mockImplementationOnce(
    streamCode(
      '// video-spec: {"durationSeconds":8,"fps":24,"width":1280,"height":720,"scenes":[{"start":0,"title":"Intro"},{"start":3,"title":"Outro"}]}\nfunction renderFrame(ctx,time,width,height){}'
    )
  )
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  const generate = screen.getByRole('button', { name: 'Generate preview' })
  await waitFor(() => expect(generate).toBeEnabled())
  await user.click(generate)
  const create = await screen.findByRole('button', {
    name: 'Download',
  })
  expect(create).toBeDisabled()
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  const send = (data: Record<string, unknown>) => {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: { source: 'video-studio-sandbox', ...data },
      })
    )
  }
  send({ type: 'ready' })
  send({ type: 'preview-ready', compileId: 1 })
  await user.click(create)
  send({ type: 'render-progress', renderId: 1, progress: 50 })
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  send({
    type: 'render-complete',
    renderId: 1,
    blob: new Blob(['video'], { type: 'video/mp4' }),
  })
  expect(screen.getByLabelText('Generated video')).toHaveAttribute(
    'src',
    'blob:studio-file'
  )
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  expect(
    screen.queryByTitle('Animated storyboard preview')
  ).not.toBeInTheDocument()
  expect(download).toHaveBeenCalledTimes(1)
  expect(download.mock.instances[0]).toHaveAttribute('href', 'blob:studio-file')
  await user.click(screen.getByRole('button', { name: 'Download' }))
  expect(download).toHaveBeenCalledTimes(2)

  const video = screen.getByLabelText('Generated video') as HTMLVideoElement
  expect(video.controls).toBe(false)
  expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled()
  fireEvent.play(video)
  expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled()
  video.currentTime = 4
  fireEvent.timeUpdate(video)
  expect(screen.getByText('00:04')).toBeVisible()
  expect(screen.getByRole('button', { name: /Outro/ })).toHaveAttribute(
    'aria-current',
    'step'
  )
  video.currentTime = 1
  fireEvent.seeked(video)
  expect(screen.getByRole('button', { name: /Intro/ })).toHaveAttribute(
    'aria-current',
    'step'
  )

  await user.click(generate)
  expect(await screen.findByTitle('Animated storyboard preview')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled()
  expect(revoke).toHaveBeenCalledWith('blob:studio-file')
})

it('shows an empty response instead of the sample or a missing spec error', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode('  '))
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The selected model returned an empty response.'
  )
  expect(screen.queryByText('Sample animation preview')).not.toBeInTheDocument()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
})

it('keeps split leading think tags out of generated code and preserves literal tags in JavaScript', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  act(() => {
    update('content', '<thi')
    update('content', 'nk>secret</th')
  })
  expect(await screen.findByText('6 characters received')).toBeVisible()
  act(() => {
    update(
      'content',
      'ink>\n// video-spec: {"durationSeconds":8,"fps":30,"width":1280,"height":720}\n'
    )
    update(
      'content',
      'function renderFrame(ctx){ctx.fillText("<think>literal</think>",0,0)}'
    )
  })
  expect(await screen.findByText(/<think>literal/)).toBeInTheDocument()
  expect(screen.queryByText(/secret/)).not.toBeInTheDocument()
  await act(async () => complete())
  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
})

it('does not infer a timeout from an unrelated number in a stream error', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const fail = playgroundApi.sendStreamRequest.mock.calls[0][3]
  await act(async () =>
    fail('Input exceeds 504 tokens', 'invalid_request_error')
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Upstream reported a stream error'
  )
})

it('distinguishes a thinking-only timeout from a retry without any model output', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValue(undefined)
  renderStudio()
  await user.click(screen.getByRole('checkbox', { name: /Auto-recover/ }))
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, update, , fail] = playgroundApi.sendStreamRequest.mock.calls[0]
  await act(async () => {
    update('reasoning', 'secret')
    fail('HTTP 504', undefined, 'req-plan')
  })
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('Reasoning 6 characters · Code 0 characters')
  expect(error).not.toHaveTextContent('secret')
  await user.click(
    screen.getByRole('button', { name: /Retry from .*shared.js/ })
  )
  const retryFail = playgroundApi.sendStreamRequest.mock.calls[1][3]
  await act(async () => retryFail('HTTP 524'))
  const retryError = await screen.findByRole('alert')
  expect(retryError).toHaveTextContent('Upstream connection timed out · 524')
  expect(retryError).toHaveTextContent(
    'Reasoning 0 characters · Code 0 characters'
  )
  expect(retryError).not.toHaveTextContent('req-plan')
})

it('offers a model-default retry only after an adaptive thinking rejection and keeps the selected effort for new projects', async () => {
  const user = userEvent.setup()
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'claude-opus-5-6', value: 'claude-opus-5-6' },
  ])
  playgroundApi.sendStreamRequest
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(
      streamCode(
        '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"}]}'
      )
    )
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Dawn')
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [request, , , fail] = playgroundApi.sendStreamRequest.mock.calls[0]
  expect(request.reasoning_effort).toBe('high')
  await act(async () =>
    fail(
      '"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.',
      'invalid_request_error',
      'req-thinking'
    )
  )
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('adaptive thinking')
  expect(error).toHaveTextContent('req-thinking')
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
  await user.click(
    screen.getByRole('button', { name: 'Retry with model defaults' })
  )
  const player = await screen.findByRole('group', { name: 'Video player' })
  expect(player).toHaveTextContent('Default')
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  for (const [retry] of playgroundApi.sendStreamRequest.mock.calls.slice(1)) {
    expect(retry).not.toHaveProperty('reasoning_effort')
    expect(retry.model).toBe('claude-opus-5-6')
  }
  expect(effort).toHaveTextContent('High')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(
    playgroundApi.sendStreamRequest.mock.calls[3][0].reasoning_effort
  ).toBe('high')
})

it.each([true, false])(
  'recovers a missing scene entry according to the automatic recovery setting (%s)',
  async (auto) => {
    const user = userEvent.setup()
    const plan =
      '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"}]}'
    const bad = 'function helper(){return 1}'
    playgroundApi.sendStreamRequest
      .mockImplementationOnce(streamCode(plan))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
    renderStudio()
    await user.type(screen.getByRole('textbox'), 'Dawn')
    if (!auto) {
      await user.click(screen.getByRole('checkbox', { name: /Auto-recover/ }))
    }
    await user.click(screen.getByRole('button', { name: 'Generate preview' }))
    await screen.findByText('scenes/01.js')
    const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[1]
    await act(async () => {
      update('reasoning', 'private thought')
      update('content', bad)
      complete({ requestId: 'req-first', finishReason: 'stop' })
    })
    if (auto) {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Retrying scenes/01.js (1/2)'
      )
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('renderScene')
      expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(2)
      await user.click(
        screen.getByRole('button', { name: /Retry from .*01\.js/ })
      )
    }
    const [retry, add, finish] = playgroundApi.sendStreamRequest.mock.calls[2]
    expect(retry.messages.at(-2)).toEqual({ role: 'assistant', content: bad })
    expect(retry.messages.at(-1).content).toContain('renderScene')
    expect(JSON.stringify(retry)).not.toContain('private thought')
    await act(async () => {
      add('content', 'function renderScene(ctx){ctx.fill()}')
      finish({ finishReason: 'stop' })
    })
    await screen.findByRole('button', { name: 'Show generated code' })
    expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  }
)

it('explains a syntax error and sends only the failed scene for correction on explicit retry', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}'
  const bad = 'function renderScene(ctx){\nconst x = ;\n}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockImplementationOnce(streamCode('function renderScene(){ /* first */ }'))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Dawn')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/02.js')
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[2]
  await act(async () => {
    update('reasoning', 'private thought')
    update('content', bad)
    complete({ requestId: 'req-second', finishReason: 'stop' })
  })
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('scenes/02.js:2:11')
  expect(error).toHaveTextContent('req-second')
  expect(error).not.toHaveTextContent(bad)
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  await user.click(screen.getByRole('button', { name: /Retry from .*02\.js/ }))
  await screen.findByRole('button', { name: 'Show generated code' })
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(4)
  const retry = playgroundApi.sendStreamRequest.mock.calls[3][0].messages
  expect(retry.at(-2)).toEqual({ role: 'assistant', content: bad })
  expect(retry.at(-1).content).toContain('2:11')
  expect(JSON.stringify(retry)).not.toMatch(/private thought|first \*\//)
})

it('recovers an empty first scene after a truncated Claude plan and finishes the score', async () => {
  const user = userEvent.setup()
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'claude-opus-5-6', value: 'claude-opus-5-6' },
  ])
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"},{"start":3,"title":"Noon"}]}'
  playgroundApi.sendStreamRequest
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('function createShared(){return {}}'))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
    .mockImplementationOnce(
      streamCode('function renderScene(ctx){ctx.stroke()}')
    )
    .mockImplementationOnce(streamCode('function composeAudio(note){}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  await user.click(screen.getByRole('combobox', { name: 'Reasoning level' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, write, finish] = playgroundApi.sendStreamRequest.mock.calls[0]
  await act(async () => {
    write('content', `${plan}\nfunction createSha`)
    finish({ finishReason: 'length' })
  })
  const [, , stop] = playgroundApi.sendStreamRequest.mock.calls[2]
  await act(async () => stop({ finishReason: 'length' }))
  const calls = playgroundApi.sendStreamRequest.mock.calls.map(([payload]) =>
    buildMessagesPayload(payload)
  )
  expect(calls).toHaveLength(6)
  expect(calls.map((call) => call.output_config?.effort)).toEqual([
    'high',
    'low',
    'low',
    'low',
    'low',
    'low',
  ])
  expect(calls[1].messages.at(-1)?.content).toContain('through shared.js')
  expect(calls[2].messages.at(-1)?.content).toContain('scenes/01.js')
  expect(calls[3].messages.slice(0, 2)).toEqual(calls[2].messages.slice(0, 2))
  expect(calls[3].messages.at(-1)?.content).toContain('scenes/01.js')
  expect(calls[3].messages).not.toEqual(calls[2].messages)
  expect(calls[4].messages.at(-1)?.content).toContain('scenes/02.js')
  expect(calls[5].messages.at(-1)?.content).toContain('audio.js')
  expect(
    await screen.findByRole('group', { name: 'Video player' })
  ).toBeVisible()
})

it('keeps low effort on an explicit retry of an exhausted project without restarting the plan', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"}]}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  for (const i of [1, 2, 3]) {
    const [, , stop] = playgroundApi.sendStreamRequest.mock.calls[i]
    await act(async () => stop({ finishReason: 'length' }))
  }
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(4)
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('output limit')
  expect(error).not.toHaveTextContent('Try a lower reasoning level')
  expect(error).toHaveTextContent('Both automatic retries have been used')
  expect(error).toHaveTextContent('Completed files are kept in this tab')
  await user.click(screen.getByRole('button', { name: /Retry from .*01\.js/ }))
  await screen.findByRole('group', { name: 'Video player' })
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(5)
  const [retry] = playgroundApi.sendStreamRequest.mock.calls[4]
  expect(retry.reasoning_effort).toBe('low')
  expect(retry.messages.at(-1).content).toContain('scenes/01.js')
  expect(effort).toHaveTextContent('High')
})

it('uses one stable hour-long Claude cache prefix across long scene requests and continuations', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Noon"},{"start":4,"title":"Night"}]}\nfunction createShared(){return {sky:"gold"}}'
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'claude-opus-5-6', value: 'claude-opus-5-6' },
  ])
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('ctx.fill()}'))
    .mockImplementationOnce(
      streamCode('function renderScene(ctx){ctx.stroke()}')
    )
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
    .mockImplementationOnce(streamCode('function composeAudio(note){}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  await user.click(screen.getByRole('combobox', { name: 'Reasoning level' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/01.js')
  const [, write, finish] = playgroundApi.sendStreamRequest.mock.calls[1]
  await act(async () => {
    write('content', 'function renderScene(ctx){\n  ctx.fill')
    finish({ finishReason: 'length' })
  })
  await screen.findByRole('group', { name: 'Video player' })
  const calls = playgroundApi.sendStreamRequest.mock.calls.map(([payload]) =>
    buildMessagesPayload(payload)
  )
  expect(calls).toHaveLength(6)
  expect(JSON.stringify([calls[0], calls[5]])).not.toContain('cache_control')
  const scenes = calls.slice(1, 5)
  const prefix = scenes[0].messages.slice(0, 2)
  expect(prefix).toEqual([
    { role: 'user', content: 'Sun' },
    {
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: expect.stringContaining('function createShared'),
          cache_control: { type: 'ephemeral', ttl: '1h' },
        },
      ],
    },
  ])
  for (const scene of scenes) {
    expect(scene.system).toBe(scenes[0].system)
    expect(scene.messages.slice(0, 2)).toEqual(prefix)
    expect(JSON.stringify(scene.messages.slice(2))).not.toContain(
      'cache_control'
    )
  }
  expect(scenes[0].messages[2].content).toContain('scenes/01.js')
  expect(scenes[3].messages[2].content).toContain('scenes/03.js')
})

it('keeps finished files when Claude runs out of output before writing code and the user lowers effort', async () => {
  const user = userEvent.setup()
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'claude-opus-5-6', value: 'claude-opus-5-6' },
  ])
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":3,"title":"Noon"}]}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockImplementationOnce(streamCode('function renderScene(ctx){ctx.fill()}'))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(
      streamCode('function renderScene(ctx){ctx.stroke()}')
    )
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  const effort = screen.getByRole('combobox', { name: 'Reasoning level' })
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(
    screen.getByRole('checkbox', { name: /Auto-recover failed files/ })
  )
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/02.js')
  const [request, , complete] = playgroundApi.sendStreamRequest.mock.calls[2]
  await act(async () =>
    complete({ finishReason: 'length', requestId: 'req-limit' })
  )
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  expect(request).toMatchObject({
    max_tokens: 16384,
    reasoning_effort: 'high',
  })
  expect(streamProtocol).toHaveBeenCalledWith('messages')
  expect(buildMessagesPayload(request).messages[1].content).toEqual([
    {
      type: 'text',
      text: expect.stringContaining('// video-spec:'),
      cache_control: { type: 'ephemeral' },
    },
  ])
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('without returning new code')
  expect(error).toHaveTextContent('req-limit')
  await user.click(effort)
  await user.click(await screen.findByRole('option', { name: 'Low' }))
  await user.click(screen.getByRole('button', { name: /Retry from .*02\.js/ }))
  expect(
    await screen.findByRole('group', { name: 'Video player' })
  ).toBeVisible()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(4)
  const [retry] = playgroundApi.sendStreamRequest.mock.calls[3]
  expect(retry.reasoning_effort).toBe('low')
  expect(retry.messages.at(-1).content).toContain('scenes/02.js')
})

it('does not append a continuation to an already full context window', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sun')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  await act(async () => {
    update('content', '// video-spec: {')
    complete({ finishReason: 'model_context_window_exceeded' })
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('context window')
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
})

it('resumes a truncated fourth scene and writes the score without repeating the finished files', async () => {
  const user = userEvent.setup()
  playgroundApi.getUserModels.mockResolvedValue([
    { label: 'gpt-6.3-astra', value: 'gpt-6.3-astra' },
  ])
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":15,"fps":24,"audio":true,"scenes":[{"start":0,"title":"A"},{"start":3,"title":"B"},{"start":7,"title":"C"},{"start":11,"title":"D"}]}'
  const partial =
    'function renderScene(ctx){\n  const color = "blue";\n  ctx.fillSty'
  playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(plan))
  for (let i = 0; i < 3; i++) {
    playgroundApi.sendStreamRequest.mockImplementationOnce(
      streamCode('function renderScene(){}')
    )
  }
  playgroundApi.sendStreamRequest
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(streamCode('function composeAudio(note){}'))
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Dawn')
  await user.click(screen.getByRole('combobox', { name: 'Reasoning level' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/04.js')
  const [request, write, finish] = playgroundApi.sendStreamRequest.mock.calls[4]
  expect(request.max_tokens).toBe(32768)
  expect(JSON.stringify(request)).not.toContain('cache_control')
  await act(async () => {
    write('reasoning', 'private thought')
    write('content', partial)
    finish({ finishReason: 'length', requestId: 'req-cut' })
  })
  expect(screen.getByRole('status')).toHaveTextContent(/Resuming scenes\/04.js/)
  const [resume, add, done] = playgroundApi.sendStreamRequest.mock.calls[5]
  expect(resume).toMatchObject({
    model: 'gpt-6.3-astra',
    group: 'default',
    reasoning_effort: 'high',
  })
  expect(resume.messages.at(-2)).toEqual({
    role: 'assistant',
    content: partial,
  })
  expect(JSON.stringify(resume)).not.toContain('private thought')
  await act(async () => {
    add('content', 'ctx.fillStyle = color;\n}')
    done({ finishReason: 'stop' })
  })
  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(7)
  expect(
    playgroundApi.sendStreamRequest.mock.calls[6][0].messages.at(-1).content
  ).toContain('audio.js')
  expect(streamProtocol).toHaveBeenCalledExactlyOnceWith('responses')
})

it('backs off on a gateway timeout and stops at two extra requests, keeping the last request ID', async () => {
  playgroundApi.sendStreamRequest.mockResolvedValue(undefined)
  renderStudio()
  fireEvent.click(screen.getByRole('button', { name: 'Try an example' }))
  const generate = screen.getByRole('button', { name: 'Generate preview' })
  await waitFor(() => expect(generate).toBeEnabled())
  fireEvent.click(generate)
  vi.useFakeTimers()
  try {
    for (let i = 0; i < 3; i++) {
      const [request, , , fail] = playgroundApi.sendStreamRequest.mock.calls[i]
      expect(request).toEqual(playgroundApi.sendStreamRequest.mock.calls[0][0])
      await act(async () => fail('HTTP 504', undefined, `req-${i}`))
      expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(i + 1)
      await act(async () => vi.advanceTimersByTimeAsync(1000 * 2 ** i))
    }
    expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('alert')).toHaveTextContent('req-2')
  } finally {
    vi.useRealTimers()
  }
})

it('cancels pending automatic recovery when the user stops after a stream disconnect', async () => {
  playgroundApi.sendStreamRequest.mockResolvedValue(undefined)
  renderStudio()
  fireEvent.click(screen.getByRole('button', { name: 'Try an example' }))
  const generate = screen.getByRole('button', { name: 'Generate preview' })
  await waitFor(() => expect(generate).toBeEnabled())
  fireEvent.click(generate)
  vi.useFakeTimers()
  try {
    await act(async () =>
      playgroundApi.sendStreamRequest.mock.calls[0][3]('Connection closed')
    )
    expect(screen.getByRole('status')).toHaveTextContent('Retrying shared.js')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => vi.advanceTimersByTimeAsync(10000))
    expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

it('reports the model output limit even when a partial file looks valid', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  await user.click(screen.getByRole('checkbox', { name: /Auto-recover/ }))
  await user.type(screen.getByRole('textbox'), 'Sun')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  await act(async () => {
    update(
      'content',
      '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"scenes":[{"start":0,"title":"Dawn"}]}'
    )
    complete({ finishReason: 'length' })
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('output limit')
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledOnce()
})

it('retries only the unfinished scene and score after a 504 when the request is unchanged', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":15,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"},{"start":6,"title":"Sun"}]}\nfunction createShared(){return {}}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockImplementationOnce(streamCode('function renderScene(ctx){}'))
    .mockResolvedValueOnce(undefined)
  const { view, studio } = renderStudio()
  await user.click(screen.getByRole('checkbox', { name: /Auto-recover/ }))
  await user.type(screen.getByRole('textbox'), 'Dawn')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByText('scenes/02.js')
  const [, update, , fail] = playgroundApi.sendStreamRequest.mock.calls[2]
  view.rerender(<div>Gallery</div>)
  await act(async () => {
    update('reasoning', 'private')
    update('content', 'function renderScene(')
    fail(
      'bad response status code 504',
      'bad_response_status_code',
      'req-scene-2'
    )
  })
  view.rerender(studio())
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent(
    'Upstream stream timed out while waiting for data · 504 · scenes/02.js'
  )
  expect(error).toHaveTextContent('Reasoning 7 characters · Code 21 characters')
  expect(error).toHaveTextContent('Request ID req-scene-2')
  expect(error).not.toHaveTextContent('private')
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  const prompt = screen.getByRole('textbox')
  await user.type(prompt, '!')
  expect(screen.getByRole('button', { name: 'Generate preview' })).toBeEnabled()
  await user.type(prompt, '{Backspace}')
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode('function renderScene(ctx){}'))
    .mockImplementationOnce(
      streamCode('function composeAudio(note){ note("bell",0,1,440) }')
    )
  await user.click(screen.getByRole('button', { name: /Retry from .*02\.js/ }))
  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(5)
  expect(playgroundApi.sendStreamRequest.mock.calls[3][0]).toEqual(
    playgroundApi.sendStreamRequest.mock.calls[2][0]
  )
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('keeps a background generation error visible after returning and loading the previous work', async () => {
  const user = userEvent.setup()
  const { view, studio } = renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await screen.findByRole('button', { name: 'Show generated code' })
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  await user.clear(screen.getByRole('textbox'))

  await user.type(
    await screen.findByRole('textbox', { name: 'What should the video show?' }),
    'A short paper-cut animation.'
  )
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  view.rerender(<div>Dashboard</div>)
  const fail = playgroundApi.sendStreamRequest.mock.calls[1][3]
  await act(async () => fail('network'))
  view.rerender(studio())
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(2)

  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('Animation code generation failed.')

  const previewFrame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  window.dispatchEvent(
    new MessageEvent('message', {
      origin: 'null',
      source: previewFrame.contentWindow,
      data: {
        source: 'video-studio-sandbox',
        type: 'preview-ready',
        compileId: 0,
      },
    })
  )

  expect(error).toHaveTextContent('Animation code generation failed.')
})

it('defaults to a single download with sound even when the preview is muted', async () => {
  const user = userEvent.setup()
  const content =
    '// video-spec: {"durationSeconds":5,"width":1280,"height":720,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Intro"},{"start":2,"title":"Lift"}]}\nfunction renderFrame(ctx,time,width,height){}\nfunction composeAudio(note,duration){note("pad",0,3,440)}'
  playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(content))
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const create = await screen.findByRole('button', { name: 'Download' })
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  const send = (data: Record<string, unknown>) =>
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: { source: 'video-studio-sandbox', ...data },
      })
    )
  if (!frame.contentWindow) throw new Error('Sandbox did not mount')
  const post = vi.spyOn(frame.contentWindow, 'postMessage')
  send({ type: 'ready' })
  send({ type: 'preview-ready', compileId: 1, audio: true })
  const listen = screen.getByRole('button', { name: 'Listen' })
  expect(listen).toBeEnabled()
  await user.click(listen)
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'preview',
      audible: true,
      offset: undefined,
    }),
    '*'
  )
  send({ type: 'listening', compileId: 1, audible: true })
  await user.click(screen.getByRole('button', { name: /Lift/ }))
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'preview', audible: true, offset: 2 }),
    '*'
  )
  const lift = screen.getByRole('button', { name: /Lift/ })
  expect(lift).toHaveAttribute('aria-current', 'step')
  send({ type: 'scene-change', compileId: 1, start: 0 })
  expect(screen.getByRole('button', { name: /Intro/ })).toHaveAttribute(
    'aria-current',
    'step'
  )
  expect(lift).not.toHaveAttribute('aria-current', 'step')
  send({ type: 'scene-change', compileId: 0, start: 2 })
  expect(lift).not.toHaveAttribute('aria-current', 'step')
  await user.click(screen.getByRole('button', { name: 'Mute preview' }))
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  const player = screen.getByRole('group', { name: 'Video player' })
  expect(player).toContainElement(
    screen.getByRole('button', { name: 'Show generated code' })
  )
  await user.click(create)
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'render', audio: true, renderId: 1 }),
    '*'
  )
  send({ type: 'render-error', renderId: 1, reason: 'recording-unsupported' })
  send({ type: 'preview-ready', compileId: 1, audio: true })
  expect(screen.getByRole('alert')).toHaveTextContent(
    'This browser does not support video recording.'
  )
  await user.click(screen.getByRole('button', { name: 'Download' }))
  send({ type: 'render-error', renderId: 2, reason: 'audio-unavailable' })
  await user.click(
    screen.getByRole('button', { name: 'Download without audio' })
  )
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'render', audio: false, renderId: 3 }),
    '*'
  )
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(1)
})

it('sends the current source only on an explicit revision and keeps it on failure', async () => {
  const user = userEvent.setup()
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await user.click(
    await screen.findByRole('button', { name: 'Revise animation' })
  )
  const revision = screen.getByRole('textbox', { name: 'What should change?' })
  expect(revision).not.toHaveAttribute('maxlength')
  await user.type(revision, 'Add drums')
  playgroundApi.sendStreamRequest.mockRejectedValueOnce(new Error('offline'))
  await user.click(screen.getByRole('button', { name: 'Apply changes' }))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  expect(
    playgroundApi.sendStreamRequest.mock.calls[1][0].messages.slice(-2)
  ).toEqual([
    { role: 'assistant', content: expect.stringContaining('// video-spec:') },
    { role: 'user', content: 'Add drums' },
  ])
})

it('uses a text model when an image generator is first in the group', async () => {
  playgroundApi.getUserModels.mockResolvedValueOnce([
    { label: 'gpt-image-2', value: 'gpt-image-2' },
    { label: 'custom-chat', value: 'custom-chat' },
  ])
  const user = userEvent.setup()
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  expect(playgroundApi.sendStreamRequest.mock.calls[0][0].model).toBe(
    'custom-chat'
  )
})

it('restores a fresh preview after cancellation and ignores the old recording', async () => {
  const user = userEvent.setup()
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const generate = await screen.findByRole('button', { name: 'Download' })
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  const source = frame.contentWindow
  const send = (data: Record<string, unknown>) =>
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source,
        data: { source: 'video-studio-sandbox', ...data },
      })
    )
  send({ type: 'ready' })
  send({ type: 'preview-ready', compileId: 1 })
  await user.click(generate)
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  send({
    type: 'render-complete',
    renderId: 1,
    blob: new Blob(['old'], { type: 'video/mp4' }),
  })
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  expect(screen.getByTitle('Animated storyboard preview')).toBeVisible()
  expect(screen.queryByLabelText('Generated video')).not.toBeInTheDocument()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(1)
})

it('offers silent download only after an empty score', async () => {
  const user = userEvent.setup()
  const content =
    '// video-spec: {"durationSeconds":2,"width":1280,"height":720,"fps":24,"audio":true}\nfunction renderFrame(ctx,time,width,height){}\nfunction composeAudio(note,duration){}'
  playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(content))
  renderStudio()
  await user.click(screen.getByRole('button', { name: 'Try an example' }))
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const generate = await screen.findByRole('button', { name: 'Download' })
  expect(generate).toBeDisabled()
  const frame = screen.getByTitle(
    'Animated storyboard preview'
  ) as HTMLIFrameElement
  for (const type of ['ready', 'preview-ready']) {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: {
          source: 'video-studio-sandbox',
          type,
          compileId: 1,
          audio: false,
        },
      })
    )
  }
  expect(screen.getByRole('alert')).toHaveTextContent('Sound is unavailable.')
  expect(
    screen.getByRole('button', { name: 'Download without audio' })
  ).toBeEnabled()
})

it('shows the requested ranges during planning and follows the third beat at eight seconds', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  renderStudio()
  await user.click(screen.getByRole('textbox'))
  await user.paste(
    '前3秒破茧，3—7秒展翅，7—11秒飞舞，11—13秒环绕，最后2秒归位。'
  )
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[0]
  act(() =>
    update(
      'content',
      '// video-spec: {"durationSeconds":15,"fps":60,"width":1920,"height":1080,"scenes":[{"start":0,"title":"蝶蚀"}]}\n'
    )
  )
  const third = await screen.findByRole('button', { name: /飞舞/ })
  expect(third).toHaveTextContent('7–11 sec')
  expect(third).toBeDisabled()
  await act(async () => {
    update('content', 'function renderFrame(ctx,time,width,height){}')
    complete()
  })
  const frame = (await screen.findByTitle(
    'Animated storyboard preview'
  )) as HTMLIFrameElement
  if (!frame.contentWindow) throw new Error('Sandbox did not mount')
  const post = vi.spyOn(frame.contentWindow, 'postMessage')
  for (const event of [
    { type: 'ready' },
    { type: 'preview-ready' },
    { type: 'playback-time', time: 8 },
    { type: 'scene-change', start: 7 },
  ]) {
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: { source: 'video-studio-sandbox', compileId: 1, ...event },
      })
    )
  }
  expect(screen.getByText('00:08')).toBeVisible()
  expect(screen.getByRole('button', { name: /飞舞/ })).toHaveAttribute(
    'aria-current',
    'step'
  )
  await user.click(screen.getByRole('button', { name: /归位/ }))
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'preview', offset: 13 }),
    '*'
  )
})

it('tracks a live scene file and does not start the next request after cancellation', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}\nfunction createShared(){return {}}'
  playgroundApi.sendStreamRequest
    .mockImplementationOnce(streamCode(plan))
    .mockResolvedValueOnce(undefined)
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sunrise')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  expect(await screen.findByText('scenes/01.js')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Dawn')
  const storyboard = within(screen.getByRole('group', { name: 'Storyboard' }))
  expect(storyboard.getByRole('button', { name: /Dawn/ })).toHaveTextContent(
    '0–2 sec'
  )
  expect(storyboard.getByRole('button', { name: /Sun/ })).toHaveTextContent(
    '2–6 sec'
  )
  const [, update, complete] = playgroundApi.sendStreamRequest.mock.calls[1]
  act(() => update('content', 'function renderScene(){}'))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await act(async () => complete())
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: 'Generate preview' })).toBeEnabled()
})

it('lets the author switch between the project entry and individual scene sources', async () => {
  const user = userEvent.setup()
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}\nfunction createShared(){return {}}'
  for (const content of [
    plan,
    'function renderScene(){const dawn = 1}',
    'function renderScene(){const sunlight = 2}',
  ]) {
    playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(content))
  }
  renderStudio()
  await user.type(screen.getByRole('textbox'), 'Sunrise')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  await user.click(
    await screen.findByRole('button', { name: 'Show generated code' })
  )
  const files = screen.getByRole('combobox', { name: 'Source file' })
  expect(files).toHaveTextContent('main.js')
  await user.click(files)
  expect(
    screen.queryByRole('option', { name: 'audio.js' })
  ).not.toBeInTheDocument()
  await user.click(
    await screen.findByRole('option', { name: /scenes\/02.js · Sun/ })
  )
  expect(files).toHaveTextContent('scenes/02.js')
  const source = screen.getByRole('textbox', { name: 'javascript' })
  expect(source).toHaveTextContent('sunlight')
  expect(source).not.toHaveTextContent('dawn')
})

it('opens the video in a dialog and loads code and prompt on demand without running gallery code', async () => {
  const user = userEvent.setup()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:gallery')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const close = vi.fn()
  galleryApi.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/video')) return { data: new Blob(['video']) }
    if (path.endsWith('/project')) {
      return {
        data: {
          success: true,
          data: {
            prompt: 'An orange sunrise',
            files: [
              { path: 'animation.js', code: 'throw Error("display only")' },
            ],
          },
        },
      }
    }
    return {
      data: {
        success: true,
        data: {
          title: 'Sunrise',
          id: 10,
          model: 'creative',
          group: 'group',
          effort: 'low',
        },
      },
    }
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AnimationDetails userId={1} id={10} scope='gallery' onClose={close} />
    </QueryClientProvider>
  )
  const dialog = within(await screen.findByRole('dialog', { name: 'Sunrise' }))
  expect(dialog.getByRole('tab', { name: 'Video' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(
    dialog.queryByRole('button', { name: 'Approve and publish' })
  ).toBeNull()
  await waitFor(() =>
    expect(document.querySelector('video')).toHaveAttribute(
      'src',
      'blob:gallery'
    )
  )
  expect(dialog.getByRole('status')).toHaveTextContent('Loading...')
  fireEvent.loadedData(dialog.getByLabelText('Sunrise', { selector: 'video' }))
  expect(dialog.queryByRole('status')).toBeNull()
  expect(galleryApi.get).not.toHaveBeenCalledWith(
    '/api/animation-gallery/10/project',
    expect.anything()
  )
  await user.click(dialog.getByRole('tab', { name: 'Code' }))
  expect(
    await dialog.findByRole('textbox', { name: 'Generated animation code' })
  ).toHaveTextContent('display only')
  expect(document.querySelector('video,iframe')).toBeNull()
  await user.click(dialog.getByRole('tab', { name: 'Animation prompt' }))
  expect(await dialog.findByText('An orange sunrise')).toBeVisible()
  await user.keyboard('{Escape}')
  expect(close).toHaveBeenCalled()
})

it('replaces the loading indicator with an error when a review video cannot play', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:failed')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  galleryApi.get.mockImplementation(async (path: string) =>
    path.endsWith('/video')
      ? { data: new Blob(['invalid']) }
      : {
          data: {
            success: true,
            data: { title: 'Moon', review_status: 'pending', effort: 'high' },
          },
        }
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AnimationDetails userId={99} id={11} scope='review' onClose={vi.fn()} />
    </QueryClientProvider>
  )
  const video = await screen.findByLabelText('Moon', { selector: 'video' })
  expect(screen.getByRole('status')).toBeVisible()
  fireEvent.error(video)
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Could not play the animation.'
  )
  expect(screen.queryByRole('status')).toBeNull()
})

it.each(['gallery', 'review', 'mine'] as const)(
  'requires explicit playback in %s after viewing the prompt, then supports local downloads',
  async (scope) => {
    const user = userEvent.setup()
    const project = {
      prompt: 'A moving light',
      files: [
        {
          path: 'project.json',
          code: JSON.stringify({
            durationSeconds: 2,
            fps: 24,
            width: 960,
            height: 540,
            audio: false,
            scenes: [{ start: 0, title: 'Light' }],
          }),
        },
        {
          path: 'shared.js',
          code: 'function createShared() { return {} }\nexport { createShared }',
        },
        {
          path: 'scenes/01.js',
          code: 'function renderScene(ctx, time, width, height) {}\nexport { renderScene }',
        },
      ],
    }
    galleryApi.get.mockImplementation(async (path: string) => ({
      data: {
        success: true,
        data: path.endsWith('/project')
          ? project
          : {
              id: 12,
              title: 'Light',
              local_render: true,
              model: 'creative',
              group: 'studio',
              effort: 'low',
              review_status: 'approved',
            },
      },
    }))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AnimationDetails userId={1} id={12} scope={scope} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    const launch = { name: 'Run code locally' }
    expect(await screen.findByRole('button', launch)).toBeVisible()
    expect(document.querySelector('iframe')).toBeNull()
    expect(galleryApi.get).not.toHaveBeenCalledWith(
      '/api/animation-gallery/12/project',
      expect.anything()
    )
    await user.click(screen.getByRole('tab', { name: 'Animation prompt' }))
    expect(await screen.findByText('A moving light')).toBeVisible()
    await user.click(screen.getByRole('tab', { name: 'Video' }))
    expect(document.querySelector('iframe')).toBeNull()
    await user.click(screen.getByRole('button', launch))
    const frame = (await screen.findByTitle(
      'Animated storyboard preview'
    )) as HTMLIFrameElement
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
    expect(galleryApi.get).not.toHaveBeenCalledWith(
      '/api/animation-gallery/12/video',
      expect.anything()
    )
    if (!frame.contentWindow) throw new Error('Sandbox did not mount')
    const post = vi.spyOn(frame.contentWindow, 'postMessage')
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'null',
          source: frame.contentWindow,
          data: { source: 'video-studio-sandbox', type: 'ready' },
        })
      )
    })
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'video-studio',
          type: 'compile',
          code: expect.arrayContaining([
            expect.stringContaining('function createShared'),
            expect.stringContaining('function renderScene'),
          ]),
        }),
        '*'
      )
    )
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'null',
          source: frame.contentWindow,
          data: {
            source: 'video-studio-sandbox',
            type: 'preview-ready',
            compileId: 1,
            audio: false,
          },
        })
      )
    })
    expect(
      screen.getByRole('button', { name: 'Download settings' })
    ).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
  }
)

it('shows the pending total and keeps review links scoped to the current queue page', async () => {
  const user = userEvent.setup()
  const title = 'Moonlight over the sea and the hills at dawn'
  galleryApi.get.mockResolvedValue({
    data: {
      success: true,
      data: {
        total: 13,
        items: [
          {
            id: 11,
            title,
            group: 'studio',
            model: 'creative',
            effort: 'low',
            review_status: 'pending',
          },
        ],
      },
    },
  })
  const root = createRootRoute()
  const studio = createRoute({
    getParentRoute: () => root,
    path: '/video-studio',
    component: () => <MyAnimations userId={99} review page={2} />,
  })
  const router = createRouter({
    routeTree: root.addChildren([studio]),
    history: createMemoryHistory({
      initialEntries: ['/video-studio?review=true&page=2'],
    }),
  })
  await router.load()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Manage animations' })
  )
  expect(await dialog.findByText('Pending review 13')).toBeVisible()
  expect(dialog.getByRole('tab', { name: 'Pending review' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(dialog.getByRole('link', { name: title })).toHaveAttribute(
    'href',
    '/video-studio?review=true&page=2&work=11'
  )
  expect(dialog.getByText('View details')).toBeVisible()
  expect(
    dialog.queryByRole('button', { name: 'Approve and publish' })
  ).toBeNull()
  expect(dialog.getByRole('button', { name: 'Next page' })).toBeDisabled()
  await user.click(dialog.getByRole('button', { name: 'Previous page' }))
  await waitFor(() =>
    expect(router.state.location.href).toBe('/video-studio?review=true&page=1')
  )
})

it('requires explicit confirmation to approve a submission in the review queue', async () => {
  const user = userEvent.setup()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:review')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const close = vi.fn()
  galleryApi.get.mockImplementation(async (path: string) =>
    path.endsWith('/video')
      ? { data: new Blob(['video']) }
      : {
          data: {
            success: true,
            data: {
              title: '',
              id: 11,
              model: 'creative',
              group: 'group',
              effort: 'high',
              review_status: 'pending',
            },
          },
        }
  )
  galleryApi.post.mockResolvedValue({ data: { success: true } })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AnimationDetails userId={99} id={11} scope='review' onClose={close} />
    </QueryClientProvider>
  )
  expect(
    await screen.findByRole('dialog', { name: 'Untitled #11' })
  ).toBeVisible()
  await user.click(
    await screen.findByRole('button', { name: 'Approve and publish' })
  )
  const confirmation = within(await screen.findByRole('alertdialog'))
  expect(galleryApi.post).not.toHaveBeenCalled()
  await user.click(
    confirmation.getByRole('button', { name: 'Approve and publish' })
  )
  expect(galleryApi.post).toHaveBeenCalledWith(
    '/api/animation-gallery/11/review/approved'
  )
  expect(close).toHaveBeenCalled()
})

it('lets admins inspect all authors, filter unpublished works and delete without republishing them', async () => {
  const user = userEvent.setup()
  const item = {
    id: 81,
    title: 'Lights',
    author_id: 73,
    review_status: 'approved',
    group: 'A',
    model: 'M',
    effort: 'high',
    created_at: 10,
    cover: 'data:image/jpeg;base64,YWJj',
    mine: false,
    unpublished_at: null,
  }
  galleryApi.get.mockImplementation(async (_path, { params }) => ({
    data: {
      success: true,
      data: {
        items: [
          params.status === 'hidden' ? { ...item, unpublished_at: 15 } : item,
        ],
        total: 1,
      },
    },
  }))
  const root = createRootRoute()
  const route = createRoute({
    getParentRoute: () => root,
    path: '/video-studio',
    component: function Management() {
      const { status } = route.useSearch()
      return <MyAnimations userId={99} review status={status} />
    },
    validateSearch: (input): { status?: 'all' | 'hidden' } => ({
      status: input.status === 'hidden' ? 'hidden' : 'all',
    }),
  })
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({
      initialEntries: ['/video-studio?review=true&status=all'],
    }),
  })
  await router.load()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  expect(await screen.findByText('User ID 73')).toBeVisible()
  expect(galleryApi.get).toHaveBeenCalledWith(
    '/api/animation-gallery',
    expect.objectContaining({
      params: expect.objectContaining({ review: true, status: 'all' }),
    })
  )
  expect(screen.getByRole('button', { name: 'Unpublish' })).toBeVisible()
  await user.click(screen.getByRole('tab', { name: 'Unpublished' }))
  const row = within(await screen.findByRole('listitem'))
  expect(await row.findByText('Unpublished')).toBeVisible()
  expect(row.queryByRole('button', { name: 'Republish' })).toBeNull()
  expect(
    row.getByRole('link', { name: 'Lights' }).getAttribute('href')
  ).toContain('status=hidden')
  await user.click(row.getByRole('button', { name: 'Delete' }))
  const confirm = within(await screen.findByRole('alertdialog'))
  expect(confirm.getByText('Lights')).toBeVisible()
  expect(confirm.getByText('User ID 73')).toBeVisible()
  expect(confirm.getByAltText('')).toHaveAttribute('src', item.cover)
  galleryApi.get.mockResolvedValue({
    data: { success: true, data: { items: [], total: 0 } },
  })
  galleryApi.delete.mockResolvedValue({ data: { success: true } })
  await user.click(confirm.getByRole('button', { name: 'Delete permanently' }))
  expect(await screen.findByText('No animations yet')).toBeVisible()
  expect(galleryApi.delete).toHaveBeenCalledWith(
    '/api/animation-gallery/81/permanent'
  )
})

it('continues writing scenes across menu changes and restores the completed work without repeating requests', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
  const { view, studio } = renderStudio()
  await user.type(screen.getByRole('textbox'), 'Dawn on the water')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, writePlan, finishPlan] =
    playgroundApi.sendStreamRequest.mock.calls[0]
  view.rerender(<div>Dashboard</div>)
  await act(async () => {
    writePlan(
      'content',
      '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"}]}\nfunction createShared(){return {}}'
    )
    finishPlan()
  })
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(2)
  view.rerender(studio())
  expect(await screen.findByText('scenes/01.js')).toBeVisible()
  expect(screen.getByRole('textbox')).toHaveValue('Dawn on the water')
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
  const [, writeScene, finishScene] =
    playgroundApi.sendStreamRequest.mock.calls[1]
  view.rerender(<div>Gallery</div>)
  playgroundApi.sendStreamRequest.mockImplementationOnce(
    streamCode('function composeAudio(note){note("bell",0,1,440)}')
  )
  await act(async () => {
    writeScene('content', 'function renderScene(ctx) { ctx.fillRect(0,0,2,2) }')
    finishScene()
  })
  view.rerender(studio(2))
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(screen.getByText('Sample animation preview')).toBeVisible()
  view.rerender(<div>Gallery</div>)
  view.rerender(studio())
  expect(
    await screen.findByRole('button', { name: 'Show generated code' })
  ).toBeVisible()
  const storyboard = within(screen.getByRole('group', { name: 'Storyboard' }))
  expect(storyboard.getByRole('button', { name: /Dawn/ })).toHaveTextContent(
    '0–6 sec'
  )
  expect(
    storyboard.queryByRole('button', { name: 'Previous slide' })
  ).toBeNull()
  expect(storyboard.queryByRole('button', { name: 'Next slide' })).toBeNull()
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
})

it('stops background generation when the signed-in session cache is cleared', async () => {
  const user = userEvent.setup()
  playgroundApi.sendStreamRequest.mockResolvedValueOnce(undefined)
  const { view, queryClient } = renderStudio()
  await user.type(screen.getByRole('textbox'), 'Night')
  await user.click(screen.getByRole('button', { name: 'Generate preview' }))
  const [, write, finish] = playgroundApi.sendStreamRequest.mock.calls[0]
  view.unmount()
  expect(playgroundApi.stopStream).not.toHaveBeenCalled()
  queryClient.clear()
  expect(playgroundApi.stopStream).toHaveBeenCalledOnce()
  await act(async () => {
    write(
      'content',
      '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"scenes":[{"start":0,"title":"Night"}]}\nfunction createShared(){return {}}'
    )
    finish()
  })
  expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(1)
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
})

it.each(['Retry', 'Repair scene (1 model request)'])(
  'identifies a failed scene and only calls the model for explicit repair: %s',
  async (action) => {
    const user = userEvent.setup()
    const plan =
      '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":false,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}\nfunction createShared(){return {}}'
    for (const code of [
      plan,
      'function renderScene(ctx){}',
      'function renderScene(ctx){\nmissing()\n}',
    ]) {
      playgroundApi.sendStreamRequest.mockImplementationOnce(streamCode(code))
    }
    renderStudio()
    await user.type(screen.getByRole('textbox'), 'Sunrise')
    await user.click(screen.getByRole('button', { name: 'Generate preview' }))
    await screen.findByRole('button', { name: 'Show generated code' })
    const frame = screen.getByTitle(
      'Animated storyboard preview'
    ) as HTMLIFrameElement
    if (!frame.contentWindow) throw new Error('Sandbox did not mount')
    const post = vi.spyOn(frame.contentWindow, 'postMessage')
    for (const type of ['ready', 'preview-error']) {
      fireEvent(
        window,
        new MessageEvent('message', {
          origin: 'null',
          source: frame.contentWindow,
          data: {
            source: 'video-studio-sandbox',
            type,
            compileId: 1,
            reason: 'frame-failed',
            errorType: 'ReferenceError',
            line: 2,
            message: 'untrusted stack text',
            time: 2.25,
          },
        })
      )
    }
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ checkTimes: [0, 1, 47 / 24, 2, 4, 143 / 24] }),
      '*'
    )
    const error = screen.getByRole('alert')
    expect(error).toHaveTextContent('scenes/02.js:2')
    expect(error).toHaveTextContent('Sun')
    await user.click(
      screen.getByRole('button', { name: 'Show generated code' })
    )
    expect(
      screen.getByRole('combobox', { name: 'Source file' })
    ).toHaveTextContent('scenes/02.js')
    await user.click(screen.getByRole('button', { name: 'Back to preview' }))
    expect(error).not.toHaveTextContent('simpler prompt')
    expect(
      screen.getByRole('button', { name: 'Repair scene (1 model request)' })
    ).toBeEnabled()
    playgroundApi.sendStreamRequest.mockImplementationOnce(
      streamCode('function renderScene(ctx) { ctx.fillRect(0,0,2,2) }')
    )
    await user.click(screen.getByRole('button', { name: action }))
    if (action !== 'Retry') {
      await screen.findByRole('button', { name: 'Show generated code' })
      expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(4)
      const prompt =
        playgroundApi.sendStreamRequest.mock.calls[3][0].messages.at(-1).content
      expect(prompt).toContain('scenes/02.js')
      expect(prompt).toContain('ReferenceError')
      expect(prompt).toContain('scenes/02.js:2')
      expect(prompt).toContain('0.25s')
      expect(prompt).not.toContain('untrusted stack text')
      expect(prompt).toContain('2.25s')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      return
    }
    expect(screen.getByTitle('Animated storyboard preview')).not.toBe(frame)
    expect(playgroundApi.sendStreamRequest).toHaveBeenCalledTimes(3)
  }
)
