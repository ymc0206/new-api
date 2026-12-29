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
import { describe, expect, test, vi } from 'vitest'

import type { ChatCompletionRequest } from '../types'
import {
  createPlaygroundStream,
  createStreamRequestController,
} from './use-stream-request'

const openSource = vi.hoisted(() => vi.fn())
vi.mock('sse.js', () => ({
  SSE: class {
    constructor(url: string, options: unknown) {
      return openSource(url, options)
    }
  },
}))
vi.mock('@/lib/api', () => ({
  getFreshAuthHeaders: async () => ({ Authorization: 'Bearer session' }),
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve
  })
  return { promise, resolve }
}

class FakeStreamSource {
  readyState = 0
  closed = false
  streamed = false
  private listeners = new Map<
    string,
    Array<(event: Event & { data?: string; readyState?: number }) => void>
  >()

  addEventListener(
    type: string,
    listener: (event: Event & { data?: string; readyState?: number }) => void
  ) {
    const listeners = this.listeners.get(type) ?? []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }

  close() {
    this.closed = true
  }

  stream() {
    this.streamed = true
  }

  emit(
    type: string,
    data?: string,
    responseCode?: number,
    headers?: Record<string, string[]>
  ) {
    const event = Object.assign(new Event(type), {
      data,
      readyState: this.readyState,
      responseCode,
      headers,
    })
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

const payload: ChatCompletionRequest = {
  model: 'test-model',
  messages: [{ role: 'user', content: 'hello' }],
  stream: true,
}

const noopCallbacks = {
  onUpdate: () => undefined,
  onComplete: () => undefined,
  onError: () => undefined,
}

describe('Messages streams', () => {
  test('sends native thinking and keyframes and reads text until message_stop', async () => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const update = vi.fn()
    const complete = vi.fn()
    const fail = vi.fn()
    await createPlaygroundStream('messages').sendStreamRequest(
      {
        model: 'anthropic/claude-opus-5-6',
        stream: true,
        group: 'default',
        max_tokens: 8192,
        reasoning_effort: 'high',
        messages: [
          { role: 'system', content: 'Write code' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Review' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,AA==' },
              },
            ],
          },
        ],
      },
      update,
      complete,
      fail
    )
    expect(openSource).toHaveBeenLastCalledWith(
      '/pg/messages',
      expect.objectContaining({ method: 'POST' })
    )
    expect(JSON.parse(openSource.mock.lastCall?.[1].payload)).toEqual({
      model: 'anthropic/claude-opus-5-6',
      stream: true,
      group: 'default',
      max_tokens: 8192,
      system: 'Write code',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Review' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: 'AA==',
              },
            },
          ],
        },
      ],
    })
    source.emit('open', undefined, 200, {
      'x-oneapi-request-id': ['req-claude'],
    })
    source.emit(
      'content_block_delta',
      '{"delta":{"type":"thinking_delta","thinking":"plan"}}'
    )
    source.emit(
      'content_block_start',
      '{"content_block":{"type":"text","text":"let "}}'
    )
    source.emit(
      'message',
      '{"type":"content_block_delta","delta":{"type":"text_delta","text":"x=1"}}'
    )
    source.emit('message_delta', '{"delta":{"stop_reason":"max_tokens"}}')
    expect(update.mock.calls).toEqual([
      ['reasoning', 'plan'],
      ['content', 'let '],
      ['content', 'x=1'],
    ])
    expect(complete).not.toHaveBeenCalled()
    source.emit('message_stop', '{}')
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      requestId: 'req-claude',
      finishReason: 'length',
    })
    expect(fail).not.toHaveBeenCalled()
    expect(source.closed).toBe(true)
  })

  test('reports silent Claude thinking separately from output, even for empty deltas', async () => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const update = vi.fn()
    const activity = vi.fn()
    const complete = vi.fn()
    await createPlaygroundStream('messages').sendStreamRequest(
      payload,
      update,
      complete,
      vi.fn(),
      activity
    )
    source.emit('message_start', '{"message":{"content":[]}}')
    expect(activity).toHaveBeenLastCalledWith('connected')
    source.emit(
      'content_block_start',
      '{"content_block":{"type":"thinking","thinking":""}}'
    )
    expect(activity).toHaveBeenLastCalledWith('thinking')
    source.emit(
      'message',
      '{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":""}}'
    )
    source.emit(
      'content_block_delta',
      '{"delta":{"type":"signature_delta","signature":"private"}}'
    )
    expect(update).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()
    source.emit(
      'content_block_delta',
      '{"delta":{"type":"text_delta","text":"function"}}'
    )
    expect(update).toHaveBeenCalledExactlyOnceWith('content', 'function')
    source.emit('message_stop', '{}')
    source.emit('message_start', '{}')
    expect(activity).toHaveBeenCalledTimes(2)
  })

  test('preserves the context window stop reason separately from max_tokens', async () => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const complete = vi.fn()
    await createPlaygroundStream('messages').sendStreamRequest(
      {
        model: 'claude-opus-5-6',
        stream: true,
        max_tokens: 128000,
        messages: [{ role: 'user', content: 'Write code' }],
      },
      vi.fn(),
      complete,
      vi.fn()
    )
    expect(JSON.parse(openSource.mock.lastCall?.[1].payload).max_tokens).toBe(
      128000
    )
    source.emit(
      'message_delta',
      '{"delta":{"stop_reason":"model_context_window_exceeded"}}'
    )
    source.emit('message_stop', '{}')
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'model_context_window_exceeded' })
    )
  })

  test.each([
    [
      'error',
      '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      'Overloaded',
    ],
    ['message', '[DONE]', 'Connection closed'],
  ])('rejects partial Messages output on %s', async (event, data, message) => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const complete = vi.fn()
    const fail = vi.fn()
    await createPlaygroundStream('messages').sendStreamRequest(
      payload,
      noopCallbacks.onUpdate,
      complete,
      fail
    )
    expect(
      JSON.parse(openSource.mock.lastCall?.[1].payload)
    ).not.toHaveProperty('thinking')
    source.emit(event, data)
    source.emit('message_stop', '{}')
    expect(fail.mock.calls[0][0]).toBe(message)
    expect(complete).not.toHaveBeenCalled()
  })
})

describe('Responses streams', () => {
  test('sends Responses input and keeps streaming until the named completion event', async () => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const { sendStreamRequest } = createPlaygroundStream('responses')
    const update = vi.fn()
    const complete = vi.fn()
    const fail = vi.fn()

    await sendStreamRequest(
      {
        model: 'gpt-6.3-astra',
        group: 'codex-pro',
        reasoning_effort: 'high',
        stream: true,
        messages: [
          { role: 'system', content: 'Write JavaScript' },
          { role: 'assistant', content: 'Prior scene' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Review this frame' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,AA==' },
              },
            ],
          },
        ],
      },
      update,
      complete,
      fail
    )

    expect(openSource).toHaveBeenLastCalledWith(
      '/pg/responses',
      expect.objectContaining({ method: 'POST' })
    )
    expect(JSON.parse(openSource.mock.lastCall?.[1].payload)).toEqual({
      model: 'gpt-6.3-astra',
      group: 'codex-pro',
      stream: true,
      store: false,
      reasoning: { effort: 'high' },
      instructions: 'Write JavaScript',
      input: [
        { role: 'assistant', content: 'Prior scene' },
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'Review this frame' },
            {
              type: 'input_image',
              image_url: 'data:image/png;base64,AA==',
              detail: 'auto',
            },
          ],
        },
      ],
    })
    source.emit('open', undefined, 200, {
      'x-oneapi-request-id': ['req-scene'],
    })
    source.emit('response.reasoning_summary_text.delta', '{"delta":"planning"}')
    source.emit(
      'response.output_text.delta',
      '{"delta":"function renderScene(){}"}'
    )
    expect(update.mock.calls).toEqual([
      ['reasoning', 'planning'],
      ['content', 'function renderScene(){}'],
    ])
    expect(complete).not.toHaveBeenCalled()

    source.emit('response.completed', '{"response":{"status":"completed"}}')
    expect(complete).toHaveBeenCalledExactlyOnceWith({ requestId: 'req-scene' })
    expect(fail).not.toHaveBeenCalled()
    expect(source.closed).toBe(true)
  })

  test.each([
    [
      'response.failed',
      '{"response":{"error":{"code":"overloaded","message":"upstream overloaded"}}}',
      'upstream overloaded',
      'overloaded',
    ],
    [
      'error',
      '{"type":"error","code":"overloaded","message":"upstream overloaded"}',
      'upstream overloaded',
      'overloaded',
    ],
    [
      'message',
      '{"error":{"code":"bad_response_status_code","message":"bad response status code 504"}}',
      'bad response status code 504',
      'bad_response_status_code',
    ],
    ['message', '[DONE]', 'Connection closed', undefined],
  ])(
    'reports a failed Responses stream ending with %s as an error',
    async (event, data, message, code) => {
      const source = new FakeStreamSource()
      openSource.mockReturnValueOnce(source)
      const { sendStreamRequest } = createPlaygroundStream('responses')
      const complete = vi.fn()
      const fail = vi.fn()
      await sendStreamRequest(payload, noopCallbacks.onUpdate, complete, fail)
      expect(
        JSON.parse(openSource.mock.lastCall?.[1].payload)
      ).not.toHaveProperty('reasoning')
      source.emit('open', undefined, 200, {
        'x-oneapi-request-id': ['req-failed'],
      })
      source.emit(event, data)
      expect(fail).toHaveBeenCalledExactlyOnceWith(message, code, 'req-failed')
      expect(complete).not.toHaveBeenCalled()
      expect(source.closed).toBe(true)
    }
  )

  test('reports the output limit from an incomplete response', async () => {
    const source = new FakeStreamSource()
    openSource.mockReturnValueOnce(source)
    const { sendStreamRequest } = createPlaygroundStream('responses')
    const complete = vi.fn()
    const fail = vi.fn()
    await sendStreamRequest(payload, noopCallbacks.onUpdate, complete, fail)
    source.emit('open', undefined, 200, {
      'x-oneapi-request-id': ['req-short'],
    })
    source.emit(
      'response.incomplete',
      '{"response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}'
    )
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      requestId: 'req-short',
      finishReason: 'length',
    })
    expect(fail).not.toHaveBeenCalled()
  })
})

describe('latest-wins stream request coordination', () => {
  test('keeps the finish reason and request ID through the final empty stream chunk', async () => {
    const source = new FakeStreamSource()
    const controller = createStreamRequestController({
      getHeaders: async () => ({}),
      createSource: () => source,
      setStreaming: () => undefined,
    })
    const completed: unknown[] = []
    await controller.send(payload, {
      ...noopCallbacks,
      onComplete: (info) => completed.push(info),
    })
    source.emit('open', undefined, 200, {
      'x-oneapi-request-id': ['req-scene'],
    })
    source.emit('message', '{"choices":[{"finish_reason":"length"}]}')
    source.emit('message', '{"choices":[]}')
    expect(completed).toEqual([])
    source.emit('message', '[DONE]')
    expect(completed).toEqual([
      { requestId: 'req-scene', finishReason: 'length' },
    ])
  })

  test.each([
    [0, 'Connection closed'],
    [502, 'HTTP 502'],
    [503, 'HTTP 503'],
  ] as const)(
    'reports transport status %s without leaking an HTML response into the editor',
    async (status, message) => {
      const source = new FakeStreamSource()
      openSource.mockReturnValueOnce(source)
      const fail = vi.fn()
      await createPlaygroundStream('responses').sendStreamRequest(
        payload,
        noopCallbacks.onUpdate,
        noopCallbacks.onComplete,
        fail
      )
      source.emit('error', status ? '<html>Unavailable</html>' : '', status)
      expect(fail.mock.calls[0][0]).toBe(message)
      expect(source.closed).toBe(true)
    }
  )

  test('reports an HTTP timeout even when the gateway returns HTML', async () => {
    const source = new FakeStreamSource()
    const errors: string[] = []
    const controller = createStreamRequestController({
      getHeaders: async () => ({}),
      createSource: () => source,
      setStreaming: () => undefined,
    })
    await controller.send(payload, {
      ...noopCallbacks,
      onError: (message) => errors.push(message),
    })
    source.emit('error', '<html>Gateway timeout</html>', 504)
    expect(errors).toEqual(['HTTP 504'])
    expect(source.closed).toBe(true)
  })

  test('treats an in-stream gateway error followed by [DONE] as one failure', async () => {
    const source = new FakeStreamSource()
    const events: string[] = []
    const controller = createStreamRequestController({
      getHeaders: async () => ({}),
      createSource: () => source,
      setStreaming: () => undefined,
    })
    await controller.send(payload, {
      onUpdate: (_, text) => events.push(text),
      onComplete: () => events.push('done'),
      onError: (message, code, requestId) =>
        events.push(`${requestId} ${code}: ${message}`),
    })
    source.emit('open', undefined, 200, {
      'x-oneapi-request-id': ['req-scene-2'],
      'x-upstream-request-id': ['provider-id'],
    })
    source.emit(
      'message',
      '{"choices":[{"delta":{"reasoning_content":"thinking"}}]}'
    )
    source.emit('message', '{"choices":[{"delta":{"content":"partial"}}]}')
    source.emit(
      'message',
      '{"error":{"message":"bad response status code 504","code":"bad_response_status_code"}}'
    )
    source.emit('message', '[DONE]')
    expect(source.closed).toBe(true)
    expect(events).toEqual([
      'thinking',
      'partial',
      'req-scene-2 bad_response_status_code: bad response status code 504',
    ])
  })

  test('reports a truncated response once when the stream closes before [DONE]', async () => {
    const source = new FakeStreamSource()
    const errors: string[] = []
    const controller = createStreamRequestController({
      getHeaders: async () => ({}),
      createSource: () => source,
      setStreaming: () => undefined,
    })
    await controller.send(payload, {
      ...noopCallbacks,
      onError: (message) => errors.push(message),
    })
    source.readyState = 2
    source.emit('readystatechange')
    source.emit('readystatechange')
    expect(errors).toEqual(['Connection closed'])
  })

  test('only creates a stream for the latest header request', async () => {
    const firstHeaders = deferred<Record<string, string>>()
    const secondHeaders = deferred<Record<string, string>>()
    let headerRequest = 0
    const sources: FakeStreamSource[] = []
    const controller = createStreamRequestController({
      getHeaders: () => {
        headerRequest += 1
        return headerRequest === 1
          ? firstHeaders.promise
          : secondHeaders.promise
      },
      createSource: () => {
        const source = new FakeStreamSource()
        sources.push(source)
        return source
      },
      setStreaming: () => undefined,
    })

    const first = controller.send(payload, noopCallbacks)
    const second = controller.send(payload, noopCallbacks)
    firstHeaders.resolve({ Authorization: 'Bearer stale' })
    await first
    expect(sources.length).toBe(0)

    secondHeaders.resolve({ Authorization: 'Bearer current' })
    await second
    expect(sources.length).toBe(1)
    expect(sources[0]?.streamed).toBe(true)
  })

  test('stop cancels a request that is still waiting for headers', async () => {
    const headers = deferred<Record<string, string>>()
    let sourceCount = 0
    const controller = createStreamRequestController({
      getHeaders: () => headers.promise,
      createSource: () => {
        sourceCount += 1
        return new FakeStreamSource()
      },
      setStreaming: () => undefined,
    })

    const request = controller.send(payload, noopCallbacks)
    controller.stop()
    headers.resolve({ Authorization: 'Bearer ignored' })
    await request

    expect(sourceCount).toBe(0)
  })

  test('dispose cancels a pending header request without a state update', async () => {
    const headers = deferred<Record<string, string>>()
    const streamingStates: boolean[] = []
    let sourceCount = 0
    const controller = createStreamRequestController({
      getHeaders: () => headers.promise,
      createSource: () => {
        sourceCount += 1
        return new FakeStreamSource()
      },
      setStreaming: (streaming) => streamingStates.push(streaming),
    })

    const request = controller.send(payload, noopCallbacks)
    controller.dispose()
    headers.resolve({ Authorization: 'Bearer ignored' })
    await request

    expect(sourceCount).toBe(0)
    expect(streamingStates).toEqual([false])
  })

  test('closes the previous source and ignores all of its later events', async () => {
    const nextHeaders = deferred<Record<string, string>>()
    let headerRequest = 0
    const sources: FakeStreamSource[] = []
    const updates: string[] = []
    const controller = createStreamRequestController({
      getHeaders: () => {
        headerRequest += 1
        if (headerRequest === 1) {
          return Promise.resolve({ Authorization: 'Bearer first' })
        }
        return nextHeaders.promise
      },
      createSource: () => {
        const source = new FakeStreamSource()
        sources.push(source)
        return source
      },
      setStreaming: () => undefined,
    })
    const callbacks = {
      onUpdate: (_type: 'reasoning' | 'content', chunk: string) =>
        updates.push(chunk),
      onComplete: () => undefined,
      onError: () => undefined,
    }

    await controller.send(payload, callbacks)
    const second = controller.send(payload, callbacks)
    expect(sources[0]?.closed).toBe(true)
    sources[0]?.emit(
      'message',
      JSON.stringify({ choices: [{ delta: { content: 'stale' } }] })
    )

    nextHeaders.resolve({ Authorization: 'Bearer second' })
    await second
    sources[1]?.emit(
      'message',
      JSON.stringify({ choices: [{ delta: { content: 'current' } }] })
    )

    expect(updates).toEqual(['current'])
  })
})
