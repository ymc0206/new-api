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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { createStore, useStore } from 'zustand'

import { handleServerError } from '@/lib/handle-server-error'

import {
  createPlaygroundStream,
  type PlaygroundProtocol,
  type StreamActivity,
} from '../../playground/hooks/use-stream-request'
import { AnimationFileStream } from '../lib/animation-file-stream'
import { FileInterruption, type RecoveryProgress } from '../lib/file-recovery'
import {
  generateProject,
  type ProjectCheckpoint,
  type ProjectRequest,
} from '../lib/generate-project'
import { applyStoryboardTiming } from '../lib/storyboard'
import {
  AnimationSourceError,
  MAX_ANIMATION_CODE_LENGTH,
  readAnimationDraft,
  sceneFilename,
  type AnimationDraft,
  type ReasoningLevel,
  type StudioDraft,
} from '../types'

export const ADAPTIVE_THINKING_REQUIRED =
  'This model requires adaptive thinking. The provider rejected the reasoning setting.'
const CONTEXT_WINDOW_EXCEEDED =
  'The model ran out of context window space. Shorten the input or use a model with a larger context window.'

const ANIMATION_CODE_ERROR_MESSAGES = new Set([
  ADAPTIVE_THINKING_REQUIRED,
  'Could not render the keyframes. The original animation was kept.',
  'Upstream connection timed out',
  'Upstream stream timed out while waiting for data',
  'Generation was interrupted',
  'Upstream reported a stream error',
  'The selected model returned an empty response.',
  CONTEXT_WINDOW_EXCEEDED,
  'The generated animation code is too large.',
  'The model omitted the soundtrack. Try again or request a silent video.',
  'The generated animation must start with a valid video specification.',
  'The generated video specification is invalid.',
  'Video duration must be between 1 and 120 seconds.',
  'Video frame rate must be between 12 and 60 fps.',
  'Video dimensions exceed the supported size or pixel count.',
  'The model did not provide a usable renderFrame function. Try generating the animation again.',
  'The rendered video exceeds the file size limit. Try a shorter duration or a smaller frame size.',
])

export type AnimationProtocol = 'auto' | PlaygroundProtocol
export type FileWait = { startedAt: number; activity?: StreamActivity }

export function animationProtocolForModel(model: string): PlaygroundProtocol {
  const name = model.trim().split('/').pop() ?? ''
  if (/^(?:anthropic[.:])?claude(?:[-_.:]|$)/iu.test(name)) return 'messages'
  if (/^(?:openai[.:])?(?:gpt|codex|o[1-9]\d*)(?:[-_.:]|$)/iu.test(name)) {
    return 'responses'
  }
  return 'chat'
}

interface StudioState extends StudioDraft {
  protocol: AnimationProtocol
  autoRecover: boolean
  recovery: RecoveryProgress | null
  editorOpen: boolean
  draft: AnimationDraft | null
  pendingCode: string
  received: AnimationFileStream['received']
  waiting: FileWait | null
  cancelGeneration: (() => void) | null
  runningModel: string
  undoWork: StudioDraft['work']
  failure: {
    message: string
    request: GenerationRequest
    checkpoint: ProjectCheckpoint
    retriesExhausted: boolean
    outputLimit: boolean
    filename: string
    position?: string
    status?: string
    requestId?: string
  } | null
}

type GenerationRequest = ProjectRequest & {
  protocol: PlaygroundProtocol
  group: string
  reasoning_effort: ReasoningLevel
}

const idle = {
  recovery: null,
  draft: null,
  pendingCode: '',
  cancelGeneration: null,
  runningModel: '',
  received: { reasoning: 0, content: 0 },
  waiting: null,
}

function createStudioWorkspace() {
  return createStore<StudioState>(() => ({
    ...idle,
    prompt: '',
    selectedGroup: '',
    selectedModel: '',
    protocol: 'auto',
    autoRecover: true,
    effort: 'low',
    work: null,
    undoWork: null,
    revision: null,
    editorOpen: true,
    failure: null,
  }))
}

export function useAnimationGeneration(userId: number) {
  const client = useQueryClient()
  const { t } = useTranslation()
  // One in-memory workspace per signed-in user. Removing the session cache
  // cancels an active job even while the studio route is unmounted.
  const { data: store } = useQuery({
    queryKey: ['video-studio-draft', userId],
    queryFn: createStudioWorkspace,
    enabled: false,
    gcTime: Infinity,
    initialData: createStudioWorkspace,
  })
  const state = useStore(store)
  const update = store.setState
  const generate = async (
    request: GenerationRequest,
    checkpoint: ProjectCheckpoint = { scenes: [] }
  ) => {
    if (store.getState().cancelGeneration) return
    const { protocol, ...project } = request
    const { sendStreamRequest, stopStream } = createPlaygroundStream(protocol)
    const controller = new AbortController()
    const { signal } = controller
    const cancelGeneration = () => {
      if (signal.aborted) return
      controller.abort()
      stopStream()
      update({ ...idle, editorOpen: true })
    }
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === 'removed' && event.query.state.data === store) {
        cancelGeneration()
      }
    })
    const reviewing =
      request.reviewIndex !== undefined ? request.previous : undefined
    const reviewProgram = reviewing?.program
    let filename = reviewProgram
      ? reviewProgram.files
        ? sceneFilename(request.reviewIndex ?? 0)
        : 'animation.js'
      : 'shared.js'
    update({
      ...idle,
      draft: reviewProgram
        ? {
            filename,
            spec: reviewProgram.spec,
            scene: reviewProgram.spec.scenes?.[request.reviewIndex ?? 0],
            code: '',
            composing: false,
            reviewPass: 1,
          }
        : null,
      cancelGeneration,
      editorOpen: false,
      failure: null,
      runningModel: request.model,
    })
    let status: string | undefined
    let requestId: string | undefined
    let recoveryAttempts = 0
    let stream = new AnimationFileStream()
    try {
      const program = await generateProject(
        {
          ...project,
          protocol,
          cacheScenePrefix:
            protocol === 'messages' &&
            animationProtocolForModel(request.model) === 'messages',
        },
        async (payload, file, prefix) => {
          signal.throwIfAborted()
          requestId = undefined
          status = undefined
          filename = file?.filename ?? 'shared.js'
          const recovery = store.getState().recovery
          stream = new AnimationFileStream(prefix)
          const startedAt = Date.now()
          const draft = file
            ? { ...file, code: stream.source }
            : readAnimationDraft(stream.source)
          update({
            draft,
            pendingCode: draft ? '' : stream.source.slice(-640),
            received: stream.received,
            waiting: { startedAt },
            recovery: recovery?.filename === filename ? recovery : null,
          })
          let timer: number | undefined
          // SSE setup finishes before the file. Wait for the response's terminal event.
          let abort: () => void
          const promise = new Promise<string>((resolve, reject) => {
            abort = () => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            // The fallback applies only to the project the user chose to retry.
            // Omit the field entirely. "none" is an explicit disable request.
            if (checkpoint.useModelDefaults) delete payload.reasoning_effort
            checkpoint.loweredFrom =
              payload.reasoning_effort === 'low' &&
              request.reasoning_effort !== 'low'
                ? request.reasoning_effort
                : undefined
            void sendStreamRequest(
              payload,
              (type, chunk) => {
                if (signal.aborted) return
                stream.append(type, chunk)
                if (stream.source.length > MAX_ANIMATION_CODE_LENGTH + 64) {
                  reject(
                    new Error('The generated animation code is too large.')
                  )
                  return
                }
                if (timer !== undefined) return
                timer = window.setTimeout(() => {
                  timer = undefined
                  if (!signal.aborted) {
                    const source = stream.source
                    const draft = file
                      ? { ...file, code: source }
                      : readAnimationDraft(source)
                    if (draft && !file) {
                      applyStoryboardTiming(draft.spec, request.instruction)
                    }
                    update({
                      received: stream.received,
                      draft,
                      pendingCode: draft ? '' : source.slice(-640),
                      waiting: stream.hasOutput
                        ? null
                        : store.getState().waiting,
                    })
                  }
                }, 100)
              },
              (info) => {
                requestId = info?.requestId
                if (info?.finishReason === 'model_context_window_exceeded') {
                  reject(new Error(CONTEXT_WINDOW_EXCEEDED))
                } else if (info?.finishReason === 'length') {
                  reject(
                    new FileInterruption(
                      payload.reasoning_effort &&
                        payload.reasoning_effort !== 'low' &&
                        stream.source.trim() === (prefix ?? '').trim()
                        ? 'The model reached its output limit without returning new code. Try a lower reasoning level.'
                        : 'The model reached its output limit before finishing the file.',
                      stream.source,
                      true
                    )
                  )
                } else if (stream.hasOutput) {
                  resolve(stream.source)
                } else {
                  reject(
                    new Error('The selected model returned an empty response.')
                  )
                }
              },
              (message, code, id) => {
                requestId = id
                status =
                  /^(502|503|504|524)$/u.exec(code ?? '')?.[1] ??
                  /\b(?:HTTP|status code)\s*:?\s*(502|503|504|524)\b/iu.exec(
                    message
                  )?.[1]
                const { reasoning, content } = stream.received
                if (
                  status === '504' ||
                  status === '524' ||
                  (code !== 'invalid_request_error' &&
                    /\b(?:timeout|timed out)\b/iu.test(message))
                ) {
                  reject(
                    new FileInterruption(
                      reasoning || content
                        ? 'Upstream stream timed out while waiting for data'
                        : 'Upstream connection timed out',
                      stream.source
                    )
                  )
                } else if (
                  /thinking\.type\.enabled/i.test(message) &&
                  /thinking\.type\.adaptive/i.test(message)
                ) {
                  reject(new Error(ADAPTIVE_THINKING_REQUIRED))
                } else if (
                  status ||
                  message === 'Connection closed' ||
                  code === 'overloaded_error' ||
                  code === 'network_error'
                ) {
                  reject(
                    new FileInterruption(
                      'Generation was interrupted',
                      stream.source
                    )
                  )
                } else if (code) {
                  reject(new Error('Upstream reported a stream error'))
                } else {
                  reject(new Error(message))
                }
              },
              (activity) => {
                if (!signal.aborted && !stream.hasOutput) {
                  update({ waiting: { startedAt, activity } })
                }
              }
            )?.catch(reject)
          })
          return promise.finally(() => {
            signal.removeEventListener('abort', abort)
            window.clearTimeout(timer)
          })
        },
        checkpoint,
        signal,
        state.autoRecover
          ? (recovery) => {
              recoveryAttempts = recovery.attempt
              update({ recovery, received: stream.received })
            }
          : undefined
      )
      if (signal.aborted) return
      if (program === reviewProgram) {
        update(idle)
        toast.info(t('No changes made'))
        return
      }
      update({
        ...idle,
        undoWork: reviewing ?? null,
        revision: null,
        work: {
          model: request.model,
          group: request.group,
          effort: checkpoint.useModelDefaults
            ? 'default'
            : request.reasoning_effort,
          prompt: request.previous?.prompt ?? request.instruction,
          program,
        },
      })
    } catch (error) {
      if (signal.aborted) return
      controller.abort()
      stopStream()
      const message = error instanceof Error ? error.message : ''
      const sourceError =
        error instanceof AnimationSourceError ? error : undefined
      const interrupted = error instanceof FileInterruption
      const known =
        interrupted ||
        !!sourceError ||
        ANIMATION_CODE_ERROR_MESSAGES.has(message)
      if (
        (sourceError ||
          (interrupted &&
            (error.limit || (state.autoRecover && stream.source)))) &&
        !request.repairScene &&
        request.reviewIndex === undefined
      ) {
        checkpoint.correction = {
          filename,
          code: stream.source,
          reason:
            interrupted && error.limit
              ? 'The previous attempt ran out of output tokens. Commit to the planned design and start writing code immediately.'
              : [message, sourceError?.position].filter(Boolean).join(' '),
        }
      }
      if (!known) {
        handleServerError(error, t('Animation code generation failed.'))
      }
      update({
        ...idle,
        editorOpen: true,
        received: stream.received,
        failure: {
          retriesExhausted: recoveryAttempts === 2,
          outputLimit: interrupted && error.limit,
          requestId,
          position: sourceError?.position,
          message: known ? message : 'Animation code generation failed.',
          request,
          checkpoint,
          filename,
          status,
        },
      })
    } finally {
      unsubscribe()
    }
  }
  return { state, update, generate }
}
