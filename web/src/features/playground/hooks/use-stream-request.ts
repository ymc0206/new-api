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
import { useEffect, useState } from 'react'
import { SSE } from 'sse.js'

import { getFreshAuthHeaders } from '@/lib/api'

import { API_ENDPOINTS, ERROR_MESSAGES } from '../constants'
import {
  getStreamReadyStateError,
  isStreamClosedReadyState,
  isStreamDoneMessage,
  parseStreamErrorDetails,
  parseStreamMessageUpdates,
} from '../lib'
import {
  buildMessagesPayload,
  buildResponsesPayload,
  MESSAGES_STREAM_EVENTS,
  parseMessagesStreamEvent,
  parseResponsesStreamEvent,
  RESPONSES_STREAM_EVENTS,
} from '../lib/streaming/stream-utils'
import type { ChatCompletionRequest } from '../types'

type StreamEvent = Event & {
  data?: string
  readyState?: number
  responseCode?: number
  headers?: Record<string, string[]>
}

interface StreamEventSource {
  readyState?: number
  addEventListener: (
    type: string,
    listener: (event: StreamEvent) => void
  ) => void
  close: () => void
  stream: () => void
}

export type StreamActivity = 'connected' | 'thinking'

interface StreamRequestCallbacks {
  onActivity?: (activity: StreamActivity) => void
  onUpdate: (type: 'reasoning' | 'content', chunk: string) => void
  onComplete: (info: { requestId?: string; finishReason?: string }) => void
  onError: (error: string, errorCode?: string, requestId?: string) => void
}

const nativeProtocols = {
  responses: {
    endpoint: API_ENDPOINTS.RESPONSES,
    payload: buildResponsesPayload,
    events: RESPONSES_STREAM_EVENTS,
    parse: parseResponsesStreamEvent,
  },
  messages: {
    endpoint: API_ENDPOINTS.MESSAGES,
    payload: buildMessagesPayload,
    events: MESSAGES_STREAM_EVENTS,
    parse: parseMessagesStreamEvent,
  },
}

export type PlaygroundProtocol = 'chat' | keyof typeof nativeProtocols

interface StreamRequestControllerRuntime {
  protocol?: PlaygroundProtocol
  getHeaders: () => Promise<Record<string, string>>
  createSource: (
    payload: ChatCompletionRequest,
    headers: Record<string, string>
  ) => StreamEventSource
  setStreaming: (streaming: boolean) => void
}

export function createStreamRequestController(
  runtime: StreamRequestControllerRuntime
) {
  const native =
    runtime.protocol && runtime.protocol !== 'chat'
      ? nativeProtocols[runtime.protocol]
      : undefined
  let source: StreamEventSource | null = null
  let generation = 0

  const closeActiveSource = (target: StreamEventSource) => {
    target.close()
    if (source === target) {
      source = null
      runtime.setStreaming(false)
    }
  }

  const send = async (
    payload: ChatCompletionRequest,
    callbacks: StreamRequestCallbacks
  ) => {
    const requestGeneration = generation + 1
    generation = requestGeneration
    const previousSource = source
    source = null
    previousSource?.close()
    runtime.setStreaming(false)

    let headers: Record<string, string>
    try {
      headers = await runtime.getHeaders()
    } catch (error: unknown) {
      if (generation !== requestGeneration) return
      callbacks.onError(
        error instanceof Error
          ? error.message
          : ERROR_MESSAGES.STREAM_START_ERROR
      )
      return
    }
    if (generation !== requestGeneration) return

    const nextSource = runtime.createSource(payload, headers)
    source = nextSource
    runtime.setStreaming(true)
    let completed = false
    let requestId: string | undefined
    let finishReason: string | undefined
    let activity: StreamActivity | undefined

    const reportActivity = (next: StreamActivity) => {
      if (activity === next || activity === 'thinking') return
      activity = next
      callbacks.onActivity?.(next)
    }

    const isCurrent = () =>
      generation === requestGeneration && source === nextSource

    const handleError = (errorMessage: string, errorCode?: string) => {
      if (!isCurrent() || completed) return
      completed = true
      callbacks.onError(errorMessage, errorCode, requestId)
      closeActiveSource(nextSource)
    }

    const handleComplete = (reason?: string) => {
      completed = true
      closeActiveSource(nextSource)
      callbacks.onComplete({ requestId, finishReason: reason })
    }

    nextSource.addEventListener('open', (event) => {
      if (!isCurrent() || completed) return
      const id = event.headers?.['x-oneapi-request-id']?.[0]
      if (id && /^[A-Za-z0-9_-]{1,128}$/u.test(id)) requestId = id
      reportActivity('connected')
    })

    const handleMessage = (event: StreamEvent) => {
      if (!isCurrent() || completed) return
      const data = event.data ?? ''
      try {
        if (native) {
          const result = native.parse(event.type, data)
          if (!result) return
          if ('activity' in result) {
            reportActivity(result.activity)
          } else if ('update' in result) {
            callbacks.onUpdate(result.update.type, result.update.chunk)
          } else if ('error' in result) {
            handleError(result.error.errorMessage, result.error.errorCode)
          } else if ('stopReason' in result) {
            finishReason = result.stopReason
          } else {
            handleComplete(result.finishReason ?? finishReason)
          }
          return
        }
        if (isStreamDoneMessage(data)) {
          handleComplete(finishReason)
          return
        }
        const updates = parseStreamMessageUpdates(
          data,
          handleError,
          (reason) => {
            finishReason = reason
          }
        )

        for (const update of updates) {
          callbacks.onUpdate(update.type, update.chunk)
        }
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('Failed to parse SSE message:', error)
        handleError(ERROR_MESSAGES.PARSE_ERROR)
      }
    }
    nextSource.addEventListener('message', handleMessage)
    if (native) {
      for (const type of native.events) {
        nextSource.addEventListener(type, handleMessage)
      }
    }

    nextSource.addEventListener('error', (event) => {
      if (!isCurrent() || completed) return
      if (!isStreamClosedReadyState(nextSource.readyState)) {
        if (event.responseCode === 0) {
          handleError(ERROR_MESSAGES.CONNECTION_CLOSED)
          return
        }
        if (
          event.responseCode === 504 ||
          event.responseCode === 524 ||
          ((event.responseCode === 502 || event.responseCode === 503) &&
            !event.data?.trimStart().startsWith('{'))
        ) {
          handleError(`HTTP ${event.responseCode}`)
          return
        }
        if (native && event.responseCode === undefined && event.data) {
          handleMessage(event)
          return
        }
        const { errorCode, errorMessage } = parseStreamErrorDetails(event.data)
        handleError(errorMessage, errorCode)
      }
    })

    nextSource.addEventListener('readystatechange', (event) => {
      if (!isCurrent() || completed) return
      const errorMessage = getStreamReadyStateError(
        event.readyState,
        nextSource
      )

      if (errorMessage) {
        handleError(errorMessage)
      } else if (isStreamClosedReadyState(event.readyState)) {
        // The connection may close without a terminal event.
        handleError(ERROR_MESSAGES.CONNECTION_CLOSED)
      }
    })

    try {
      if (!isCurrent()) return
      nextSource.stream()
    } catch (error: unknown) {
      if (!isCurrent() || completed) return
      // eslint-disable-next-line no-console
      console.error('Failed to start SSE stream:', error)
      handleError(ERROR_MESSAGES.STREAM_START_ERROR)
    }
  }

  const cancel = (notify: boolean) => {
    generation += 1
    const activeSource = source
    source = null
    activeSource?.close()
    if (notify) runtime.setStreaming(false)
  }

  const stop = () => cancel(true)
  const dispose = () => cancel(false)

  return { send, stop, dispose }
}

export function createPlaygroundStream(
  protocol: PlaygroundProtocol,
  setStreaming: (active: boolean) => void = () => {}
) {
  const native = protocol === 'chat' ? undefined : nativeProtocols[protocol]
  const endpoint = native?.endpoint ?? API_ENDPOINTS.CHAT_COMPLETIONS
  const controller = createStreamRequestController({
    protocol,
    getHeaders: getFreshAuthHeaders,
    createSource: (payload, headers) =>
      new SSE(endpoint, {
        start: false,
        headers,
        method: 'POST',
        payload: JSON.stringify(native ? native.payload(payload) : payload),
      }) as StreamEventSource,
    setStreaming,
  })
  return {
    sendStreamRequest: (
      payload: ChatCompletionRequest,
      onUpdate: StreamRequestCallbacks['onUpdate'],
      onComplete: StreamRequestCallbacks['onComplete'],
      onError: StreamRequestCallbacks['onError'],
      onActivity?: StreamRequestCallbacks['onActivity']
    ) =>
      controller.send(payload, { onUpdate, onComplete, onError, onActivity }),
    stopStream: controller.stop,
    dispose: controller.dispose,
  }
}

export function createChatStream(setStreaming: (active: boolean) => void) {
  return createPlaygroundStream('chat', setStreaming)
}

export function useStreamRequest() {
  const [isStreaming, setIsStreaming] = useState(false)
  const [stream] = useState(() => createChatStream(setIsStreaming))
  useEffect(() => stream.dispose, [stream])
  return {
    sendStreamRequest: stream.sendStreamRequest,
    stopStream: stream.stopStream,
    isStreaming,
  }
}
