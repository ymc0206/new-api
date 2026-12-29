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
import { ERROR_MESSAGES } from '../../constants'
import type { ChatCompletionChunk, ChatCompletionRequest } from '../../types'

const STREAM_DONE_MESSAGE = '[DONE]'
const STREAM_CLOSED_READY_STATE = 2

type StreamUpdateType = 'reasoning' | 'content'

export type StreamMessageUpdate = {
  type: StreamUpdateType
  chunk: string
}

type StreamErrorPayload = {
  error?: {
    code?: string
    message?: string
  }
}

export type StreamErrorDetails = {
  errorCode?: string
  errorMessage: string
}

export function parseStreamErrorDetails(data?: string): StreamErrorDetails {
  const fallbackMessage = data || ERROR_MESSAGES.API_REQUEST_ERROR

  if (!data) {
    return { errorMessage: fallbackMessage }
  }

  try {
    const parsed = JSON.parse(data) as StreamErrorPayload

    if (!parsed?.error) {
      return { errorMessage: fallbackMessage }
    }

    return {
      errorCode: parsed.error.code || undefined,
      errorMessage: parsed.error.message || fallbackMessage,
    }
  } catch {
    return { errorMessage: fallbackMessage }
  }
}

export function parseStreamMessageUpdates(
  data: string,
  onError?: (message: string, code?: string) => void,
  onFinishReason?: (reason: string) => void
): StreamMessageUpdate[] {
  const chunk = JSON.parse(data) as ChatCompletionChunk & StreamErrorPayload
  // Once a heartbeat has committed HTTP 200, the relay reports failures
  // as a data event followed by [DONE]. That is not a successful completion.
  if (chunk.error) {
    const { errorMessage, errorCode } = parseStreamErrorDetails(data)
    onError?.(errorMessage, errorCode)
    return []
  }
  const choice = chunk.choices?.[0]
  if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
    onFinishReason?.(choice.finish_reason)
  }
  const delta = choice?.delta

  if (!delta) {
    return []
  }

  const updates: StreamMessageUpdate[] = []
  const reasoning = delta.reasoning_content ?? delta.reasoning

  if (reasoning) {
    updates.push({ type: 'reasoning', chunk: reasoning })
  }

  if (delta.content) {
    updates.push({ type: 'content', chunk: delta.content })
  }

  return updates
}

export function isStreamDoneMessage(data: string): boolean {
  return data === STREAM_DONE_MESSAGE
}

function splitSystemMessage(messages: ChatCompletionRequest['messages']) {
  const first = messages[0]
  const instructions =
    first?.role === 'system' && typeof first.content === 'string'
      ? first.content
      : undefined
  return {
    instructions,
    input: instructions === undefined ? messages : messages.slice(1),
  }
}

export function buildResponsesPayload(request: ChatCompletionRequest) {
  const { model, group, stream, reasoning_effort, messages, max_tokens } =
    request
  const { instructions, input } = splitSystemMessage(messages)
  return {
    model,
    group,
    stream,
    store: false,
    instructions,
    reasoning: reasoning_effort ? { effort: reasoning_effort } : undefined,
    max_output_tokens: max_tokens,
    input: input.map(({ role, content }) => ({
      role,
      content:
        typeof content === 'string'
          ? content
          : content.map((part) =>
              part.type === 'image_url'
                ? {
                    type: 'input_image',
                    image_url: part.image_url?.url,
                    detail: 'auto',
                  }
                : {
                    type: role === 'assistant' ? 'output_text' : 'input_text',
                    text: part.text,
                  }
            ),
    })),
  }
}

export const RESPONSES_STREAM_EVENTS = [
  'response.output_text.delta',
  'response.reasoning_text.delta',
  'response.reasoning_summary_text.delta',
  'response.completed',
  'response.done',
  'response.incomplete',
  'response.failed',
  'response.error',
] as const

type ResponsesEvent = {
  type?: string
  delta?: string
  code?: string
  message?: string
  error?: StreamErrorPayload['error']
  response?: {
    status?: string
    error?: StreamErrorPayload['error']
    incomplete_details?: { reason?: string }
  }
}

type NativeStreamResult =
  | { activity: 'connected' | 'thinking' }
  | { stopReason: string }
  | { update: StreamMessageUpdate }
  | { complete: true; finishReason?: string }
  | { error: StreamErrorDetails }

export function parseResponsesStreamEvent(
  eventType: string,
  data: string
): NativeStreamResult | undefined {
  if (isStreamDoneMessage(data)) {
    return { error: { errorMessage: ERROR_MESSAGES.CONNECTION_CLOSED } }
  }

  const event = JSON.parse(data) as ResponsesEvent
  const type = event.type ?? eventType
  if (typeof event.delta === 'string' && event.delta) {
    switch (type) {
      case 'response.output_text.delta':
        return { update: { type: 'content', chunk: event.delta } }
      case 'response.reasoning_text.delta':
      case 'response.reasoning_summary_text.delta':
        return { update: { type: 'reasoning', chunk: event.delta } }
    }
  }

  const {
    status,
    incomplete_details,
    error: responseError,
  } = event.response ?? {}
  if (type === 'response.incomplete' || status === 'incomplete') {
    if (incomplete_details?.reason === 'max_output_tokens') {
      return { complete: true, finishReason: 'length' }
    }
    return {
      error: {
        errorMessage: ERROR_MESSAGES.API_REQUEST_ERROR,
        errorCode: incomplete_details?.reason ?? 'response_incomplete',
      },
    }
  }

  const error = responseError ?? event.error
  if (
    error ||
    eventType === 'error' ||
    type === 'error' ||
    type === 'response.error' ||
    type === 'response.failed' ||
    status === 'failed'
  ) {
    return {
      error: {
        errorMessage:
          error?.message ?? event.message ?? ERROR_MESSAGES.API_REQUEST_ERROR,
        errorCode: error?.code ?? event.code ?? 'response_failed',
      },
    }
  }
  if (
    type === 'response.completed' ||
    (type === 'response.done' && status === 'completed')
  ) {
    return { complete: true }
  }
}

function messagesThinking(
  model: string,
  effort: string | undefined,
  maxTokens: number
) {
  if (!effort || effort === 'default') return {}
  const name = (model.toLowerCase().split('/').pop() ?? '').replaceAll('.', '-')
  if (effort === 'none') {
    if (/^claude-(opus-5-5|mythos|fable)/u.test(name)) {
      return {
        thinking: { type: 'adaptive' },
        output_config: { effort: 'low' },
      }
    }
    return {
      thinking: {
        type: name.startsWith('claude-sonnet-5-5')
          ? 'between_tools'
          : 'disabled',
      },
    }
  }

  // Older Claude generations take a token budget instead of adaptive thinking.
  if (
    /^claude-(?:3-|(?:sonnet|opus|haiku)-4(?:$|-(?:[0-5](?:-|$)|20\d{6})))/u.test(
      name
    )
  ) {
    const ratios: Record<string, number> = {
      minimal: 0.05,
      low: 0.2,
      medium: 0.5,
      high: 0.8,
      xhigh: 0.95,
      max: 0.95,
    }
    const budget = Math.max(
      1024,
      Math.floor(maxTokens * (ratios[effort] ?? 0.8))
    )
    return { thinking: { type: 'enabled', budget_tokens: budget } }
  }
  if (effort === 'minimal') effort = 'low'
  if (
    effort === 'xhigh' &&
    /^claude-(?:sonnet-4-6|opus-4-6|mythos-preview)/u.test(name)
  ) {
    effort = 'max'
  }
  return { thinking: { type: 'adaptive' }, output_config: { effort } }
}

export function buildMessagesPayload(request: ChatCompletionRequest) {
  const { model, group, stream, max_tokens = 8192, reasoning_effort } = request
  const { instructions, input } = splitSystemMessage(request.messages)
  return {
    model,
    group,
    stream,
    max_tokens,
    system: instructions,
    ...messagesThinking(model, reasoning_effort, max_tokens),
    messages: input.map(({ role, content }) => ({
      role,
      content:
        typeof content === 'string'
          ? content
          : content.map((part) => {
              if (part.type !== 'image_url') {
                return {
                  type: 'text',
                  text: part.text,
                  cache_control: part.cache_control,
                }
              }
              const image =
                /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/u.exec(
                  part.image_url?.url ?? ''
                )
              if (!image) throw new Error(ERROR_MESSAGES.PARSE_ERROR)
              return {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: image[1],
                  data: image[2],
                },
              }
            }),
    })),
  }
}

export const MESSAGES_STREAM_EVENTS = [
  'message_start',
  'content_block_start',
  'content_block_delta',
  'message_delta',
  'message_stop',
] as const

type MessageBlock = { type?: string; text?: string; thinking?: string }

export function parseMessagesStreamEvent(
  eventType: string,
  data: string
): NativeStreamResult | undefined {
  if (isStreamDoneMessage(data)) {
    return { error: { errorMessage: ERROR_MESSAGES.CONNECTION_CLOSED } }
  }
  const event = JSON.parse(data) as StreamErrorPayload & {
    type?: string
    content_block?: MessageBlock
    delta?: MessageBlock & { stop_reason?: string }
  }
  const type = event.type ?? eventType
  if (event.error || type === 'error') {
    return { error: parseStreamErrorDetails(data) }
  }
  if (type === 'message_start') return { activity: 'connected' }
  if (type === 'message_stop') return { complete: true }
  if (type === 'message_delta' && event.delta?.stop_reason) {
    const reason = event.delta.stop_reason
    return { stopReason: reason === 'max_tokens' ? 'length' : reason }
  }
  const block =
    type === 'content_block_start'
      ? event.content_block
      : type === 'content_block_delta'
        ? event.delta
        : undefined
  if ((block?.type === 'text' || block?.type === 'text_delta') && block.text) {
    return { update: { type: 'content', chunk: block.text } }
  }
  if (block?.type === 'thinking' || block?.type === 'thinking_delta') {
    // Opus 5.6 may stream empty deltas until the summary is available.
    return block.thinking
      ? { update: { type: 'reasoning', chunk: block.thinking } }
      : { activity: 'thinking' }
  }
  if (block?.type === 'redacted_thinking') return { activity: 'thinking' }
}

export function isStreamClosedReadyState(readyState?: number): boolean {
  return readyState === STREAM_CLOSED_READY_STATE
}

export function getStreamReadyStateError(
  eventReadyState: number | undefined,
  source: unknown
): string | null {
  const status = (source as { status?: number }).status

  if (
    eventReadyState !== undefined &&
    eventReadyState >= STREAM_CLOSED_READY_STATE &&
    status !== undefined &&
    status !== 200
  ) {
    return `HTTP ${status}: ${ERROR_MESSAGES.CONNECTION_CLOSED}`
  }

  return null
}
