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
import type { ChatCompletionRequest } from '../../playground/types'
import { AnimationSourceError, MissingSceneEntryError } from '../types'
import { SCENE_ENTRY } from './animation-prompts'

export type RecoveryProgress = {
  filename: string
  attempt: number
  resuming: boolean
  lowerReasoning?: true
}

export class FileInterruption extends Error {
  constructor(
    message: string,
    readonly partial: string,
    readonly limit = false
  ) {
    super(message)
  }
}

const adaptiveClaude =
  /^claude-(?:(?:opus|sonnet|mythos|fable)-5|haiku-5-5|opus-4-[678]|sonnet-4-6)(?:[-_:]|$)/iu

function claudeModelName(model: string) {
  return (model.trim().split('/').pop() ?? '')
    .replace(/^anthropic[.:]/iu, '')
    .replaceAll('.', '-')
}

// Keep per-file requests bounded so adaptive thinking cannot consume a very
// large response budget before returning any usable animation code.
export function animationOutputLimit(model: string, protocol: string) {
  const name = model.trim().split('/').pop() ?? ''
  if (
    protocol === 'responses' &&
    /^(?:openai[.:])?(?:gpt-[5-9]|codex|o[34])(?:[-_.:]|$)/iu.test(name)
  ) {
    return 32768
  }
  if (protocol === 'messages') {
    // Adaptive thinking consumes the same output budget as visible code.
    // https://platform.claude.com/docs/en/about-claude/models/overview
    const claude = claudeModelName(model)
    if (adaptiveClaude.test(claude)) {
      return 16_384
    }
    // Legacy thinking budgets are derived from max_tokens.
    if (
      /^claude-(?:(?:opus|sonnet)-4|mythos|fable)(?:[-_:]|$)/iu.test(claude)
    ) {
      return 32_000
    }
  }
  return 8192
}

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, delay)
    const abort = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

// All supported entry points require a function body or an arrow. Do not
// echo a plain-text answer back as assistant code on automatic or manual retry.
export function hasAnimationSource(source: string) {
  return /[({]|=>/u.test(source)
}

// Keep the cached storyboard and all assistant code byte-for-byte identical.
// Only the final instruction changes, including when continuing a partial file.
function recoveryRequest(request: ChatCompletionRequest, compact: boolean) {
  const last = request.messages.at(-1)
  if (last?.role !== 'user' || typeof last.content !== 'string') return request
  const instruction = compact
    ? 'The last request exhausted its entire output budget without producing code. Start coding immediately. Use the simplest complete implementation of the chosen design, with only the indispensable helpers. Avoid alternative designs, long comments and optional embellishments.'
    : 'Start coding immediately. Aim for a compact implementation in about 100 concise lines. Use procedural loops and shared helpers instead of repeated literals. Finish all required blocks before adding details.'
  return {
    ...request,
    reasoning_effort: 'low',
    messages: [
      ...request.messages.slice(0, -1),
      {
        ...last,
        content: `${last.content}\n${instruction} Keep the requested file format, timing, renderer, motion and sound cues.`,
      },
    ],
  }
}

// A single budget for the project, regardless of how many scenes it has.
export class FileRecovery {
  private attempts = 0

  constructor(
    private readonly signal: AbortSignal,
    private readonly onRecovery?: (progress: RecoveryProgress) => void,
    private readonly protocol?: string,
    private lowerReasoning = false
  ) {}

  async write<T>(
    filename: string,
    payload: ChatCompletionRequest,
    send: (request: ChatCompletionRequest, prefix: string) => Promise<string>,
    parse: (source: string) => T
  ): Promise<T> {
    let prefix = ''
    let compact = false
    let request = this.lowerReasoning
      ? recoveryRequest(payload, false)
      : payload
    let correction: ChatCompletionRequest | undefined
    while (true) {
      this.signal.throwIfAborted()
      let source = ''
      try {
        source = await send(request, prefix)
        this.signal.throwIfAborted()
        return parse(source)
      } catch (error) {
        this.signal.throwIfAborted()
        if (!this.onRecovery || this.attempts >= 2) throw error
        if (source && !hasAnimationSource(source)) {
          if (correction) throw error
          correction = {
            ...payload,
            messages: [
              ...payload.messages,
              {
                role: 'user',
                content: `Write ${filename} again. The previous answer contained no JavaScript. Follow the storyboard and required file format exactly. Return only the complete JavaScript file.`,
              },
            ],
          }
        } else if (error instanceof MissingSceneEntryError) {
          if (correction) throw error
          prefix = ''
          correction = {
            ...payload,
            messages: [
              ...payload.messages,
              { role: 'assistant', content: source },
              {
                role: 'user',
                content: `Correct ${filename}. ${error.message} Return the complete corrected file starting with ${SCENE_ENTRY} { and close the function. Preserve the drawing code, timing and project renderer. No imports, exports or Markdown.`,
              },
            ],
          }
        } else if (error instanceof FileInterruption) {
          if (error.limit) {
            const noNewCode = error.partial.trim() === prefix.trim()
            const adaptive =
              this.protocol === 'messages' &&
              adaptiveClaude.test(claudeModelName(request.model))
            const effort = request.reasoning_effort ?? ''
            if (
              adaptive &&
              ['medium', 'high', 'xhigh', 'max'].includes(effort)
            ) {
              this.lowerReasoning = true
            } else if (noNewCode) {
              // A previous file can already have lowered effort for this one.
              // Never spend a retry on an identical empty response.
              if (
                !adaptive ||
                !['low', 'minimal'].includes(effort) ||
                compact
              ) {
                throw error
              }
              this.lowerReasoning = true
              compact = true
            }
          }
          prefix = error.partial
        } else if (prefix && error instanceof AnimationSourceError) {
          // An invalid splice must never reach the sandbox. Rebuild just this file.
          prefix = ''
          correction = {
            ...payload,
            messages: [
              ...payload.messages,
              {
                role: 'user',
                content: `The continuation of ${filename} was invalid. Regenerate the complete file from the beginning. Keep the timing, renderer and key visuals. Reuse the shared helpers, replace repeated code with loops, and close all blocks before adding optional details.`,
              },
            ],
          }
        } else {
          throw error
        }
        this.attempts++
        this.onRecovery({
          filename,
          attempt: this.attempts,
          resuming: !!prefix,
          ...(this.lowerReasoning ? { lowerReasoning: true } : {}),
        })
        if (error instanceof FileInterruption && !error.limit) {
          await waitForRetry(1000 * this.attempts, this.signal)
        }
        request = correction ?? payload
        if (prefix) {
          request = {
            ...request,
            messages: [
              ...request.messages,
              { role: 'assistant', content: prefix },
              {
                role: 'user',
                content: `The stream stopped partway through ${filename}. Continue the same file. Start by repeating the final non-empty line exactly, completing it if it was cut mid-token, then supply only the missing code. Do not repeat earlier lines, wrap in Markdown or explain. Finish all blocks and keep the planned timing.`,
              },
            ],
          }
        }
        if (this.lowerReasoning) request = recoveryRequest(request, compact)
      }
    }
  }
}
