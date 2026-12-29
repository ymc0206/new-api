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
import { expect, it, vi } from 'vitest'

import { AnimationFileStream } from '../lib/animation-file-stream'
import { animationOutputLimit, FileInterruption } from '../lib/file-recovery'
import { generateProject } from '../lib/generate-project'

const plan =
  '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Sun"}]}'
const request = { model: 'gpt-6.3-astra', stream: true, instruction: 'Sunrise' }

it('corrects just the missing entry and shares the recovery limit with transport errors', async () => {
  const invalid = 'function helpers(){return 1}'.padEnd(4835)
  const progress = vi.fn()
  const calls: string[] = []
  const run = generateProject(
    request,
    async (payload, file, prefix) => {
      calls.push(file?.filename ?? 'shared.js')
      if (!file) return plan
      if (file.composing) {
        throw new FileInterruption('audio cut', 'function composeAudio(', true)
      }
      if (calls.length === 2) return invalid
      expect(prefix).toBe('')
      expect(payload.messages.at(-2)).toEqual({
        role: 'assistant',
        content: invalid,
      })
      expect(payload.messages.at(-1)?.content).toContain(
        'function renderScene(ctx, time, width, height, shared, localTime, sceneDuration)'
      )
      return 'function renderScene(ctx){ctx.fill()}'
    },
    { scenes: [] },
    new AbortController().signal,
    progress
  )
  await expect(run).rejects.toThrow('audio cut')
  expect(calls).toEqual([
    'shared.js',
    'scenes/01.js',
    'scenes/01.js',
    'audio.js',
    'audio.js',
  ])
  expect(progress.mock.calls.map(([item]) => item.attempt)).toEqual([1, 2])
})

it('does not make a paid retry for a recoverable local module export', async () => {
  const files = [
    plan,
    'export default function paint(ctx,t,w,h){ctx.fillRect(t,0,w,h)}',
    'function composeAudio(){}',
  ]
  const progress = vi.fn()
  const program = await generateProject(
    request,
    async () => files.shift() ?? '',
    { scenes: [] },
    new AbortController().signal,
    progress
  )
  expect(program.files?.scenes[0]).toContain('renderScene')
  expect(progress).not.toHaveBeenCalled()
})

it('stops if the corrected scene is still missing the entry', async () => {
  const progress = vi.fn()
  const write = vi
    .fn()
    .mockResolvedValueOnce(plan)
    .mockResolvedValue('function helper(){}')
  await expect(
    generateProject(
      request,
      write,
      { scenes: [] },
      new AbortController().signal,
      progress
    )
  ).rejects.toThrow(/renderScene/)
  expect(write).toHaveBeenCalledTimes(3)
  expect(progress).toHaveBeenCalledOnce()
})

it.each([
  ['gpt-6.3-astra', 'responses', 32768],
  ['anthropic/claude-opus-5-6', 'messages', 16384],
  ['claude-opus-5-6', 'messages', 16384],
  ['anthropic.claude-sonnet-4-6-v1:0', 'messages', 16384],
  ['claude-opus-4.7', 'messages', 16384],
  ['claude-opus-4-5-20251101', 'messages', 32000],
  ['claude-sonnet-4', 'messages', 32000],
  ['claude-opus-5-6', 'chat', 8192],
  ['custom-model', 'messages', 8192],
  ['custom-model', 'responses', 8192],
  ['gpt-4o', 'chat', 8192],
])('respects the file output budget for %s on %s', (model, protocol, limit) => {
  expect(animationOutputLimit(model, protocol)).toBe(limit)
})

it.each([
  [
    'function renderScene(ctx){\n  ctx.fillSty',
    'ctx.fillStyle = "red";\n}',
    'function renderScene(ctx){\n  ctx.fillStyle = "red";\n}',
  ],
  [
    'function renderScene(ctx){\n  ctx.fillSty',
    'le = "red";\n}',
    'function renderScene(ctx){\n  ctx.fillStyle = "red";\n}',
  ],
  [
    'function renderScene(ctx){\n  ctx.fillSty',
    'function renderScene(ctx){ctx.fill()}',
    'function renderScene(ctx){ctx.fill()}',
  ],
  [
    `${plan}\nfunction createSha`,
    'function createShared(){return {}}',
    `${plan}\nfunction createShared(){return {}}`,
  ],
  [
    'function renderScene(ctx){\n  const',
    ' x = 1;\n}',
    'function renderScene(ctx){\n  const x = 1;\n}',
  ],
  [
    'function renderScene(ctx){\n  const strokeWidth = Math.max(0.6, 1',
    'strokeWidth = Math.max(0.6, 1.5);\n  ctx.lineWidth = strokeWidth;\n}',
    'function renderScene(ctx){\n  const strokeWidth = Math.max(0.6, 1.5);\n  ctx.lineWidth = strokeWidth;\n}',
  ],
])(
  'preserves file boundaries after a truncated line followed by %s and %s',
  (prefix, next, expected) => {
    const stream = new AnimationFileStream(prefix)
    stream.append('reasoning', 'hidden')
    stream.append('content', next)
    expect(stream.source).toBe(expected)
  }
)

it('rebuilds an invalid continuation once and shares the retry budget across files', async () => {
  const progress = vi.fn()
  const calls: string[] = []
  const run = generateProject(
    request,
    async (payload, file, prefix) => {
      calls.push(file?.filename ?? 'shared.js')
      if (!file) return plan
      if (file.composing) {
        throw new FileInterruption('audio interrupted', '', true)
      }
      if (calls.length === 2) {
        throw new FileInterruption('cut', 'function renderScene(ctx){', true)
      }
      if (calls.length === 3) return 'function renderScene(ctx){ @ }'
      expect(prefix).toBe('')
      expect(payload.messages.at(-1)?.content).toContain(
        'Regenerate the complete file from the beginning'
      )
      return 'function renderScene(ctx){ ctx.fill() }'
    },
    { scenes: [] },
    new AbortController().signal,
    progress
  )
  await expect(run).rejects.toThrow('audio interrupted')
  expect(calls).toEqual([
    'shared.js',
    'scenes/01.js',
    'scenes/01.js',
    'scenes/01.js',
    'audio.js',
  ])
  expect(progress.mock.calls.map(([item]) => item.resuming)).toEqual([
    true,
    false,
  ])
})

it('does not send an extra paid request for an explicit one-shot scene repair', async () => {
  const write = vi.fn().mockRejectedValue(new FileInterruption('cut', '', true))
  const previous = await generateProject(request, async (_, file) => {
    if (!file) return plan
    return file.composing
      ? 'function composeAudio(){}'
      : 'function renderScene(){}'
  })
  await expect(
    generateProject(
      {
        ...request,
        repairScene: { index: 0, errorType: 'ReferenceError', time: 0 },
        previous: {
          program: previous,
          prompt: 'Sunrise',
          group: 'default',
          effort: 'high',
          model: request.model,
        },
      },
      write,
      { scenes: [] },
      new AbortController().signal,
      vi.fn()
    )
  ).rejects.toThrow('cut')
  expect(write).toHaveBeenCalledOnce()
})

it('stops when a continuation hits the limit again without adding any code', async () => {
  const partial = 'function renderScene(ctx){'
  const write = vi
    .fn()
    .mockResolvedValueOnce(plan)
    .mockRejectedValue(new FileInterruption('cut', partial, true))
  const progress = vi.fn()
  await expect(
    generateProject(
      request,
      write,
      { scenes: [] },
      new AbortController().signal,
      progress
    )
  ).rejects.toThrow('cut')
  expect(write).toHaveBeenCalledTimes(3)
  expect(progress).toHaveBeenCalledOnce()
})

it('continues partially generated Claude files at low effort and keeps it for the project', async () => {
  const storyboard =
    '// video-spec: {"width":960,"height":540,"durationSeconds":9,"fps":24,"audio":true,"scenes":[{"start":0,"title":"One"},{"start":3,"title":"Two"},{"start":6,"title":"Three"}]}'
  const scene = 'function renderScene(ctx){ctx.fill()}'
  const progress = vi.fn()
  const calls: [string, string | undefined, string][] = []
  const program = await generateProject(
    {
      ...request,
      model: 'claude-opus-5-6',
      protocol: 'messages',
      reasoning_effort: 'high',
    },
    async (payload, file, prefix = '') => {
      const name = file?.filename ?? 'shared.js'
      calls.push([name, payload.reasoning_effort, prefix])
      if (!file) return storyboard
      if (name === 'scenes/03.js' && payload.reasoning_effort === 'high') {
        throw new FileInterruption(
          'cut',
          'function renderScene(ctx){ctx.beginPath();',
          true
        )
      }
      return file.composing ? 'function composeAudio(){}' : scene
    },
    { scenes: [] },
    new AbortController().signal,
    progress
  )
  expect(calls).toEqual([
    ['shared.js', 'high', ''],
    ['scenes/01.js', 'high', ''],
    ['scenes/02.js', 'high', ''],
    ['scenes/03.js', 'high', ''],
    ['scenes/03.js', 'low', 'function renderScene(ctx){ctx.beginPath();'],
    ['audio.js', 'low', ''],
  ])
  expect(program.files?.scenes).toHaveLength(3)
  expect(progress).toHaveBeenCalledExactlyOnceWith({
    filename: 'scenes/03.js',
    attempt: 1,
    resuming: true,
    lowerReasoning: true,
  })
})

it('changes an already low Claude request once and stops on repeated empty output', async () => {
  const write = vi
    .fn()
    .mockResolvedValueOnce(plan)
    .mockRejectedValue(new FileInterruption('no code', '', true))
  const progress = vi.fn()
  await expect(
    generateProject(
      {
        ...request,
        model: 'claude-opus-5-6',
        protocol: 'messages',
        reasoning_effort: 'low',
      },
      write,
      { scenes: [] },
      new AbortController().signal,
      progress
    )
  ).rejects.toThrow('no code')
  expect(write).toHaveBeenCalledTimes(3)
  expect(write.mock.calls[2][0].messages).not.toEqual(
    write.mock.calls[1][0].messages
  )
  expect(progress).toHaveBeenCalledOnce()
})

it('regenerates a scene that returned only unrelated prose without forwarding the prose', async () => {
  const unrelated = 'Unrelated kitchen tips.\nUse a chopping board.'
  const write = vi
    .fn()
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(unrelated)
    .mockResolvedValueOnce('function renderScene(ctx){ctx.fill()}')
    .mockResolvedValueOnce('function composeAudio(){}')
  const result = await generateProject(
    request,
    write,
    { scenes: [] },
    new AbortController().signal,
    vi.fn()
  )
  expect(result.files?.scenes).toEqual([
    'function renderScene(ctx){ctx.fill()}',
  ])
  expect(write).toHaveBeenCalledTimes(4)
  const retry = write.mock.calls[2][0]
  expect(retry.messages.at(-1).content).toContain('scenes/01.js')
  expect(retry.messages).not.toEqual(write.mock.calls[1][0].messages)
  expect(JSON.stringify(retry)).not.toContain('chopping board')
})
