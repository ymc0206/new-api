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

import type { PlaygroundProtocol } from '../../playground/hooks/use-stream-request'
import type {
  ChatCompletionMessage,
  ChatCompletionRequest,
} from '../../playground/types'
import {
  parseAnimationCode,
  parseAnimationModule,
  projectHeader,
  sceneFilename,
  type AnimationDraft,
  type AnimationFiles,
  type AnimationProgram,
  type AnimationSpec,
  type AnimationWork,
} from '../types'
import {
  ANIMATION_CODE_SYSTEM_PROMPT,
  scenePrompt,
  SCORE_SYSTEM_PROMPT,
} from './animation-prompts'
import {
  FileRecovery,
  hasAnimationSource,
  type RecoveryProgress,
} from './file-recovery'
import { reviewScene } from './review-scene'
import { applyStoryboardTiming } from './storyboard'

export interface ProjectRequest extends Omit<
  ChatCompletionRequest,
  'messages'
> {
  instruction: string
  protocol?: PlaygroundProtocol
  cacheScenePrefix?: boolean
  previous?: AnimationWork
  reviewIndex?: number
  repairScene?: {
    index: number
    time: number
    errorType: string
    line?: number
  }
}

// Only syntactically complete files are reusable. The current stream can
// still fail after delivering a partial (or even apparently complete) file.
export interface ProjectCheckpoint {
  useModelDefaults?: boolean
  loweredFrom?: string
  plan?: { spec: AnimationSpec; shared: string }
  scenes: string[]
  correction?: { filename: string; code: string; reason: string }
}

export async function generateProject(
  request: ProjectRequest,
  writeFile: (
    payload: ChatCompletionRequest,
    draft?: AnimationDraft,
    prefix?: string
  ) => Promise<string>,
  checkpoint: ProjectCheckpoint = { scenes: [] },
  signal: AbortSignal = new AbortController().signal,
  onRecovery?: (progress: RecoveryProgress) => void
): Promise<AnimationProgram> {
  const {
    instruction,
    protocol,
    previous,
    repairScene,
    reviewIndex,
    cacheScenePrefix,
    ...options
  } = request
  if (previous && reviewIndex !== undefined) {
    return reviewScene(previous, reviewIndex, options, writeFile, signal)
  }
  const old = previous?.program
  if (repairScene) {
    if (!old?.files || !old.spec.scenes[repairScene.index]) {
      throw new Error('The generated video specification is invalid.')
    }
    checkpoint.plan = { spec: old.spec, shared: old.files.shared }
  }
  const messages: ChatCompletionRequest['messages'] = [
    { role: 'system', content: ANIMATION_CODE_SYSTEM_PROMPT },
  ]
  if (previous && old) {
    messages.push(
      { role: 'user', content: previous.prompt },
      {
        role: 'assistant',
        content: projectHeader(
          old.spec,
          old.files ? old.files.shared : old.code
        ),
      }
    )
  }
  messages.push({ role: 'user', content: instruction })
  // Keep recovery requests inside the current file. Review and repair have
  // separate, explicitly confirmed request limits.
  const recovery = new FileRecovery(
    signal,
    repairScene ? undefined : onRecovery,
    checkpoint.useModelDefaults ? undefined : protocol,
    !!onRecovery &&
      !repairScene &&
      !checkpoint.useModelDefaults &&
      !!checkpoint.loweredFrom &&
      checkpoint.loweredFrom === options.reasoning_effort
  )
  const writeProjectFile = async <T>(
    messages: ChatCompletionRequest['messages'],
    parse: (source: string) => T,
    draft?: AnimationDraft
  ) => {
    const filename = draft?.filename ?? 'shared.js'
    const correction = checkpoint.correction
    if (correction?.filename === filename) {
      if (hasAnimationSource(correction.code)) {
        messages.push({ role: 'assistant', content: correction.code })
      }
      messages.push({
        role: 'user',
        content: `Correct ${filename}. ${correction.reason} Return the complete corrected file only, not a continuation. Keep the design and timing. Simplify repeated code to fit the output limit. Check all delimiters and the required synchronous entry point. Use strict JavaScript without imports, exports, TypeScript or Markdown.`,
      })
    }
    return recovery.write(
      filename,
      { ...options, messages },
      (payload, prefix) => writeFile(payload, draft, prefix),
      parse
    )
  }
  if (!checkpoint.plan) {
    const plan = await writeProjectFile(messages, parseAnimationCode)
    applyStoryboardTiming(plan.spec, instruction)
    if (plan.code !== undefined) return plan
    checkpoint.plan = plan
  }
  const { spec, shared } = checkpoint.plan
  const files: AnimationFiles = { shared, scenes: checkpoint.scenes }
  const brief = previous
    ? `Original brief: ${previous.prompt}\nRevision: ${instruction}`
    : instruction
  const context = projectHeader(spec, shared)
  // Keep shot-specific instructions after the shared.js breakpoint. An hour
  // write costs twice the base input price, so use it only when at least two
  // more shots can reuse the prefix and thinking may exceed five minutes.
  let sceneContext: ChatCompletionMessage['content'] = context
  if (cacheScenePrefix && !repairScene && spec.scenes.length > 1) {
    const useHourCache =
      spec.scenes.length >= 3 &&
      ['high', 'xhigh', 'max'].includes(options.reasoning_effort ?? '')
    sceneContext = [
      {
        type: 'text',
        text: context,
        cache_control: useHourCache
          ? { type: 'ephemeral', ttl: '1h' }
          : { type: 'ephemeral' },
      },
    ]
  }
  // Each call receives the same plan, and at most one previous scene. Never
  // grow the conversation with the completed files of the current project.
  const writeModule = async (
    filename: string,
    target: string,
    index?: number
  ) => {
    const composing = index === undefined
    const prior = composing ? old?.files?.audio : old?.files?.scenes[index]
    const revision = prior ? `\nPrevious version of this file:\n${prior}` : ''
    let repair = ''
    if (repairScene) {
      const start = spec.scenes[repairScene.index].start
      const end =
        spec.scenes[repairScene.index + 1]?.start ?? spec.durationSeconds
      const location = repairScene.line
        ? `${filename}:${repairScene.line}`
        : filename
      repair = `\nThe previous version failed with ${repairScene.errorType} at ${location}, film time ${repairScene.time}s (localTime ${Number((repairScene.time - start).toFixed(4))}s, scene ${start}–${end}s).
Trace that frame through the previous code and the exact createShared() return value. Check method names, argument and return types, array bounds, variable scope and the renderer's ctx API. Fix the cause in this file. Do not suppress exceptions or skip drawing. Preserve design and timing. Return the complete corrected scene only.`
    }
    return writeProjectFile(
      [
        {
          role: 'system',
          content: composing ? SCORE_SYSTEM_PROMPT : scenePrompt(spec),
        },
        { role: 'user', content: brief },
        { role: 'assistant', content: composing ? context : sceneContext },
        {
          role: 'user',
          content: `Write ${filename} for ${target}.${revision}${repair}`,
        },
      ],
      (content) =>
        parseAnimationModule(
          content,
          composing ? 'composeAudio' : 'renderScene'
        ),
      {
        spec,
        scene: composing ? undefined : spec.scenes[index],
        filename,
        composing,
        code: '',
      }
    )
  }

  if (repairScene && old?.files) {
    const { index } = repairScene
    const scenes = [...old.files.scenes]
    scenes[index] = await writeModule(
      sceneFilename(index),
      spec.scenes[index].title,
      index
    )
    return { spec, files: { ...old.files, scenes } }
  }
  for (let index = files.scenes.length; index < spec.scenes.length; index++) {
    const scene = spec.scenes[index]
    const end = spec.scenes[index + 1]?.start ?? spec.durationSeconds
    const target = `scene ${index + 1} from ${scene.start}s to ${end}s`
    files.scenes.push(await writeModule(sceneFilename(index), target, index))
  }
  if (spec.audio) files.audio = await writeModule('audio.js', 'the full score')
  return { spec, files }
}
