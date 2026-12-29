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
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

import { describe, expect, test } from 'vitest'

import {
  buildCCSwitchURL,
  CC_SWITCH_LATEST_RELEASE_URL,
  CC_SWITCH_USAGE_AUTO_INTERVAL,
  getCCSwitchUsageBaseUrl,
  getDefaultCCSwitchEndpoint,
  isValidCCSwitchEndpoint,
  normalizeCCSwitchLanguage,
  resolveCCSwitchEndpointInfo,
  resolveCCSwitchServerAddress,
} from './cc-switch.ts'

function buildURL() {
  return buildCCSwitchURL({
    app: 'codex',
    name: 'Yunmian Codex',
    models: { model: 'gpt-5.6-luna' },
    apiKey: 'sk-test-key',
    serverAddress: 'https://www.yunmian.tech/',
    endpoint: 'https://www.yunmian.tech/v1',
    language: 'zh-CN',
  })
}

function getUsageConfig() {
  const url = new URL(buildURL())
  const encoded = url.searchParams.get('usageScript')
  assert.ok(encoded)
  const script = Buffer.from(encoded, 'base64').toString('utf8')
  return runInNewContext(script) as {
    request: { url: string; headers: Record<string, string> }
    extractor: (response: unknown) => unknown
  }
}

describe('CC Switch provider import', () => {
  test.each(['openai_responses', 'openai_chat', 'anthropic'] as const)(
    'imports Codex image tool support with %s without copying credentials into the headers',
    (apiFormat) => {
      const params = new URL(
        buildCCSwitchURL({
          app: 'codex',
          apiFormat,
          name: '云棉 Codex',
          models: { model: 'gpt-6.2-sol' },
          apiKey: 'sk-test-key',
          serverAddress: 'https://console.example.com',
          endpoint: 'https://relay.example.com/v1',
        })
      ).searchParams

      expect(params.get('configFormat')).toBe('toml')
      const config = Buffer.from(params.get('config') ?? '', 'base64').toString(
        'utf8'
      )
      expect(config).not.toContain('model_catalog_url')
      expect(config).not.toContain('api_key_model_discovery')
      expect(config).toContain('model_provider = "yunmian"')
      expect(config).toContain('[model_providers.yunmian]')
      expect(config).toContain('requires_openai_auth = false')
      expect(config).toContain(
        'http_headers = { "x-openai-actor-authorization" = "new-api" }'
      )
      expect(config).not.toContain('sk-test-key')
      expect(params.get('apiKey')).toBe('sk-test-key')
      expect(params.get('endpoint')).toBe('https://relay.example.com/v1')
      expect(params.get('model')).toBe('gpt-6.2-sol')
      expect(params.get('apiFormat')).toBe(apiFormat)
    }
  )

  test('queries balances on a separate management address without changing the API endpoint', () => {
    const params = new URL(
      buildCCSwitchURL({
        app: 'codex',
        name: 'Example',
        models: { model: 'gpt-5.4' },
        apiKey: 'sk-test-key',
        serverAddress: 'https://console.example.com',
        endpoint: 'https://relay.example.com/v1',
        usageBaseUrl: 'https://console.example.com/gateway/',
      })
    ).searchParams
    expect(params.get('endpoint')).toBe('https://relay.example.com/v1')
    expect(params.get('usageBaseUrl')).toBe(
      'https://console.example.com/gateway'
    )
    const script = runInNewContext(
      Buffer.from(params.get('usageScript') ?? '', 'base64').toString('utf8')
    )
    expect(script.request.url).toBe('{{baseUrl}}/api/usage/token/')
    expect(script.request.headers.Authorization).toBe('Bearer {{apiKey}}')
  })
  test.each([
    [
      'https://cdn.example.com/logo.svg?v=2',
      'https://cdn.example.com/logo.svg?v=2',
    ],
    ['/logo.png', 'https://example.com/logo.png'],
    ['https://yunmian.tech/icon', 'https://yunmian.tech/loading-logo.jpg'],
    ['https://example.com/icon', 'https://example.com/icon'],
    ['https://example.com:3002/logo.png', null],
    ['https://127.0.0.1/logo.png', null],
    ['https://localhost/logo.png', null],
    ['http://example.com/logo.png', null],
    ['data:image/png;base64,AA==', null],
    ['https://user:password@example.com/logo.png', null],
    ['https://[invalid', null],
    [undefined, null],
  ])(
    'imports logo %s without blocking provider import',
    (iconUrl, expected) => {
      const url = new URL(
        buildCCSwitchURL({
          app: 'codex',
          name: 'Example Codex',
          models: { model: 'gpt-5.4' },
          apiKey: 'sk-test-key',
          serverAddress: 'https://example.com',
          endpoint: 'https://example.com/v1',
          iconUrl,
        })
      )
      expect(url.searchParams.get('iconUrl')).toBe(expected)
      expect(url.searchParams.get('icon')).toBe('newapi')
      assert.equal(url.searchParams.get('name'), 'Example Codex')
    }
  )

  test('links to the official latest release page', () => {
    const url = new URL(CC_SWITCH_LATEST_RELEASE_URL)
    assert.equal(url.hostname, 'github.com')
    assert.equal(url.pathname, '/farion1231/cc-switch/releases/latest')
  })

  test('prefers the configured HTTPS server over the development origin', () => {
    assert.equal(
      resolveCCSwitchServerAddress(
        JSON.stringify({ server_address: 'https://www.yunmian.tech/' }),
        'http://dev.example.com:3002'
      ),
      'https://www.yunmian.tech'
    )
    assert.equal(
      resolveCCSwitchServerAddress(null, 'http://localhost:3002/'),
      'http://localhost:3002'
    )
  })

  test('uses homepage API addresses and falls back to the server address', () => {
    assert.deepEqual(
      resolveCCSwitchEndpointInfo(
        {
          server_address: 'https://server.yunmian.tech',
          api_info: [
            {
              url: 'https://api-a.yunmian.tech/',
              route: '线路 A',
              description: '低延迟入口',
              color: 'green',
            },
            {
              url: 'https://api-b.yunmian.tech',
              route: '线路 B',
              description: '备用入口',
              color: 'blue',
            },
            { url: 'https://api-a.yunmian.tech' },
          ],
        },
        'http://localhost:3002'
      ),
      [
        {
          url: 'https://api-a.yunmian.tech',
          route: '线路 A',
          description: '低延迟入口',
          color: 'green',
        },
        {
          url: 'https://api-b.yunmian.tech',
          route: '线路 B',
          description: '备用入口',
          color: 'blue',
        },
      ]
    )
    assert.deepEqual(
      resolveCCSwitchEndpointInfo(
        { server_address: 'https://server.yunmian.tech/' },
        'http://localhost:3002'
      ),
      [
        {
          url: 'https://server.yunmian.tech',
          route: '',
          description: '',
          color: '',
        },
      ]
    )
  })

  test('normalizes the website language for the usage request', () => {
    assert.equal(normalizeCCSwitchLanguage('zh'), 'zh-CN')
    assert.equal(normalizeCCSwitchLanguage('zh-Hant'), 'zh-TW')
    assert.equal(normalizeCCSwitchLanguage('fr'), 'en')
  })

  test('builds application defaults and validates selectable endpoints', () => {
    assert.equal(
      getDefaultCCSwitchEndpoint('codex', 'https://www.yunmian.tech/'),
      'https://www.yunmian.tech/v1'
    )
    assert.equal(
      getDefaultCCSwitchEndpoint('codex', 'https://www.yunmian.tech/v1/'),
      'https://www.yunmian.tech/v1'
    )
    assert.equal(
      getDefaultCCSwitchEndpoint('claude', 'https://www.yunmian.tech/'),
      'https://www.yunmian.tech'
    )
    assert.equal(
      getDefaultCCSwitchEndpoint('gemini', 'https://www.yunmian.tech/'),
      'https://www.yunmian.tech'
    )
    for (const app of [
      'grokbuild',
      'opencode',
      'openclaw',
      'hermes',
    ] as const) {
      assert.equal(
        getDefaultCCSwitchEndpoint(app, 'https://www.yunmian.tech/'),
        'https://www.yunmian.tech/v1'
      )
    }
    assert.equal(isValidCCSwitchEndpoint('https://api.yunmian.tech/v1'), true)
    assert.equal(isValidCCSwitchEndpoint('ftp://api.yunmian.tech'), false)
    assert.equal(isValidCCSwitchEndpoint('/v1'), false)
    assert.equal(
      getCCSwitchUsageBaseUrl('https://api.yunmian.tech/v1/'),
      'https://api.yunmian.tech'
    )
    expect(getCCSwitchUsageBaseUrl('https://example.com/gateway/v1beta/')).toBe(
      'https://example.com/gateway'
    )
  })

  test('maps application choices to identifiers supported by CC Switch', () => {
    const apps = [
      'claude',
      'claude-desktop',
      'codex',
      'copilot',
      'gemini',
      'agy',
      'grokbuild',
      'opencode',
      'openclaw',
      'hermes',
      'pi',
      'mcode',
      'kimi',
      'dsh',
      'omp',
      'workbuddy',
      'zcode',
    ] as const

    for (const app of apps) {
      const url = new URL(
        buildCCSwitchURL({
          app,
          name: app,
          models: { model: 'gpt-test-model' },
          apiKey: 'sk-test-key',
          serverAddress: 'https://www.yunmian.tech',
          endpoint: getDefaultCCSwitchEndpoint(app, 'https://www.yunmian.tech'),
        })
      )

      assert.equal(url.searchParams.get('app'), app)
      assert.equal(url.searchParams.get('model'), 'gpt-test-model')
    }
  })

  test.each([
    ['claude-desktop', 'anthropic', 'https://example.com/gateway'],
    ['claude', 'openai_chat', 'https://example.com/gateway/v1'],
    ['codex', 'anthropic', 'https://example.com/gateway'],
    ['opencode', 'anthropic', 'https://example.com/gateway/v1'],
    ['opencode', 'gemini_native', 'https://example.com/gateway/v1beta'],
    ['openclaw', 'anthropic', 'https://example.com/gateway'],
    ['pi', 'gemini_native', 'https://example.com/gateway'],
    ['agy', 'gemini_native', 'https://example.com/gateway'],
    ['copilot', 'openai_responses', 'https://example.com/gateway/v1'],
    ['hermes', 'anthropic', 'https://example.com/gateway'],
  ] as const)('builds the %s endpoint for %s', (app, format, endpoint) => {
    expect(
      getDefaultCCSwitchEndpoint(app, 'https://example.com/gateway/v1/', format)
    ).toBe(endpoint)
  })

  test('generates a same-origin Codex catalog while keeping backup and usage hosts separate', () => {
    const props = {
      app: 'codex' as const,
      name: 'Example',
      apiKey: 'sk-fixture',
      endpoint: 'https://primary.example/base/v1/',
      serverAddress: 'https://example.com',
      usageBaseUrl: 'https://usage.example',
      backupAddresses: [
        'https://backup.example/gateway/v1beta',
        'https://primary.example/base',
        'https://backup.example/gateway/',
        'http://insecure.example',
        'https://user@invalid.example',
        'https://one.example,https://two.example',
      ],
      models: { model: 'gpt-6.2-sol' },
      useCodexCatalog: true,
      codexOptions: new Map([
        ['vendor/custom & 1', { fast: true, toolMode: 'code' as const }],
        ['gpt-6.2-sol', { lite: true, toolMode: 'direct' as const }],
      ]),
    }
    const params = new URL(buildCCSwitchURL(props)).searchParams
    expect(params.get('endpoint')).toBe(
      'https://primary.example/base/v1,https://backup.example/gateway/v1'
    )
    expect(params.get('usageBaseUrl')).toBe('https://usage.example')
    const config = atob(params.get('config') ?? '')
    expect(config).toContain(
      'model_catalog_url = "https://primary.example/base/v1/codex/models?fast=vendor%2Fcustom+%26+1&code=vendor%2Fcustom+%26+1&lite=gpt-6.2-sol&direct=gpt-6.2-sol"'
    )
    expect(config).toContain('[features]\napi_key_model_discovery = true')
    expect(config).not.toContain('sk-fixture')
    for (const overrides of [
      { useCodexCatalog: false },
      { apiFormat: 'openai_chat' as const },
      { apiFormat: 'anthropic' as const },
    ]) {
      const link = new URL(buildCCSwitchURL({ ...props, ...overrides }))
      const withoutCatalog = atob(link.searchParams.get('config') ?? '')
      expect(withoutCatalog).not.toContain('model_catalog_url')
      expect(withoutCatalog).not.toContain('api_key_model_discovery')
    }
  })

  test('exports an Antigravity gateway with per-model limits, reasoning and image preferences', () => {
    const options = {
      displayName: '自定义',
      maxTokens: 64000,
      maxOutputTokens: 32000,
      effortVariants: ['low', 'high'],
      defaultEffort: 'high',
      supportsImages: false,
    }
    const props = {
      app: 'agy' as const,
      apiFormat: 'openai_chat' as const,
      name: 'Example',
      apiKey: 'sk-test',
      serverAddress: 'https://example.com',
      endpoint: 'https://example.com/v1',
      models: { model: 'gemini-4-neon' },
      additionalModels: ['alias', 'gemini-4-neon', 'alias'],
      agyOptions: new Map([
        ['alias', options],
        ['removed', options],
      ]),
    }
    const params = new URL(buildCCSwitchURL(props)).searchParams
    expect(params.get('model')).toBe('gemini-4-neon')
    expect(params.get('apiFormat')).toBe('openai_chat')
    expect(
      JSON.parse(
        Buffer.from(params.get('config') ?? '', 'base64').toString('utf8')
      )
    ).toEqual({
      gateway: {
        models: ['gemini-4-neon', 'alias'],
        defaultModel: 'gemini-4-neon',
        modelOptions: { alias: options },
      },
    })
    for (const limits of [
      {},
      { maxOutputTokens: 1 },
      { maxTokens: 1.5 },
      { maxTokens: 63999, maxOutputTokens: 32000 },
      { maxTokens: 0 },
    ]) {
      expect(() =>
        buildCCSwitchURL({ ...props, agyOptions: new Map([['alias', limits]]) })
      ).toThrow('Invalid Antigravity context window')
    }
  })

  test.each(['openai_chat', 'openai_responses', 'anthropic'] as const)(
    'accepts %s for ZCode and only Chat for WorkBuddy',
    (apiFormat) => {
      const props = {
        name: 'Example',
        apiKey: 'sk-fixture',
        serverAddress: 'https://example.com',
        endpoint: 'https://example.com',
        models: { model: 'demo' },
        apiFormat,
      }
      expect(
        new URL(buildCCSwitchURL({ ...props, app: 'zcode' })).searchParams.get(
          'apiFormat'
        )
      ).toBe(apiFormat)
      const workbuddy = () => buildCCSwitchURL({ ...props, app: 'workbuddy' })
      if (apiFormat === 'openai_chat') {
        expect(new URL(workbuddy()).searchParams.get('app')).toBe('workbuddy')
      } else {
        expect(workbuddy).toThrow('Unsupported CC Switch API format')
      }
    }
  )

  test('imports Copilot model IDs once in order using its native config', () => {
    const url = new URL(
      buildCCSwitchURL({
        app: 'copilot',
        name: 'Example Copilot',
        apiFormat: 'openai_responses',
        models: { model: ' gpt-5.4 ' },
        additionalModels: [
          'claude-sonnet-4-6',
          'gpt-5.4',
          '',
          ' claude-sonnet-4-6 ',
          '自定义模型',
        ],
        apiKey: 'sk-test-key',
        serverAddress: 'https://example.com',
        endpoint: 'https://example.com/v1',
      })
    )
    expect(url.searchParams.get('apiFormat')).toBe('openai_responses')
    expect(url.searchParams.get('model')).toBe('gpt-5.4')
    expect(url.searchParams.get('configFormat')).toBe('json')
    expect(
      JSON.parse(
        Buffer.from(url.searchParams.get('config') ?? '', 'base64').toString(
          'utf8'
        )
      )
    ).toEqual({
      provider: { baseUrl: 'https://example.com/v1', apiKey: 'sk-test-key' },
      models: [
        { id: 'gpt-5.4' },
        { id: 'claude-sonnet-4-6' },
        { id: '自定义模型' },
      ],
    })
    expect(url.searchParams.get('usageBaseUrl')).toBe('https://example.com')
  })

  test('omits blank Claude models and keeps its native format', () => {
    const url = new URL(
      buildCCSwitchURL({
        app: 'claude',
        name: 'Example Claude',
        models: { model: '   ', haikuModel: '' },
        apiKey: 'sk-test-key',
        serverAddress: 'https://example.com',
        endpoint: 'https://example.com',
      })
    )
    expect(url.searchParams.get('model')).toBeNull()
    expect(url.searchParams.get('haikuModel')).toBeNull()
    expect(url.searchParams.get('apiFormat')).toBe('anthropic')
    expect(url.searchParams.get('config')).toBeNull()
  })

  test('rejects a protocol the selected client does not support', () => {
    expect(() =>
      buildCCSwitchURL({
        app: 'gemini',
        name: 'Example Gemini',
        models: { model: 'gemini-test' },
        apiFormat: 'anthropic',
        apiKey: 'sk-test-key',
        serverAddress: 'https://example.com',
        endpoint: 'https://example.com',
      })
    ).toThrow('Unsupported CC Switch API format')
  })

  test('imports the selected API endpoint instead of forcing the default', () => {
    const url = new URL(
      buildCCSwitchURL({
        app: 'codex',
        name: 'Custom endpoint',
        models: { model: 'gpt-5.6-luna' },
        apiKey: 'sk-test-key',
        serverAddress: 'https://www.yunmian.tech',
        endpoint: 'https://api.yunmian.tech/openai/v1/',
      })
    )

    assert.equal(
      url.searchParams.get('endpoint'),
      'https://api.yunmian.tech/openai/v1'
    )
    assert.equal(
      url.searchParams.get('usageBaseUrl'),
      'https://api.yunmian.tech/openai'
    )
  })

  test('imports token usage query with a separate root base URL', () => {
    const url = new URL(buildURL())

    assert.equal(
      url.searchParams.get('endpoint'),
      'https://www.yunmian.tech/v1'
    )
    assert.equal(url.searchParams.get('apiKey'), 'sk-test-key')
    assert.equal(url.searchParams.get('usageEnabled'), 'true')
    assert.equal(
      url.searchParams.get('usageBaseUrl'),
      'https://www.yunmian.tech'
    )
    assert.equal(
      url.searchParams.get('usageAutoInterval'),
      String(CC_SWITCH_USAGE_AUTO_INTERVAL)
    )

    const config = getUsageConfig()
    assert.equal(config.request.url, '{{baseUrl}}/api/usage/token/')
    assert.equal(config.request.headers.Authorization, 'Bearer {{apiKey}}')
    assert.equal(config.request.headers['Accept-Language'], 'zh-CN')
  })

  test('converts internal token quota to USD units', () => {
    const result = getUsageConfig().extractor({
      code: true,
      data: {
        labels: {
          account_balance: '账户余额',
          key_quota: 'Key 额度',
          api_key: 'API 密钥',
        },
        account: {
          total_available: 4_173_405_439,
        },
        name: 'Codex key',
        total_granted: 5_000_000,
        total_used: 1_000_000,
        total_available: 4_000_000,
        unlimited_quota: false,
      },
    })

    // The extractor runs in another VM realm; compare its returned values.
    expect(result).toEqual([
      {
        isValid: true,
        planName: '账户余额',
        remaining: 8346.810878,
        unit: 'USD',
      },
      {
        isValid: true,
        planName: 'Key 额度',
        total: 10,
        used: 2,
        remaining: 8,
        unit: 'USD',
        extra: 'Codex key',
      },
    ])
  })

  test('includes the account total when the usage response exposes account usage', () => {
    const result = getUsageConfig().extractor({
      code: true,
      data: {
        account: {
          total_available: 8_000_000,
        },
        user_quota: {
          total_used: 2_000_000,
        },
        total_available: 4_000_000,
        total_granted: 5_000_000,
        total_used: 1_000_000,
        unlimited_quota: false,
      },
    })

    const plans = structuredClone(result) as Array<Record<string, unknown>>
    expect(plans[0]).toMatchObject({
      remaining: 16,
      used: 4,
      total: 20,
      unit: 'USD',
    })
  })

  test.each([0, 1])(
    'shows unlimited quota beside the account when usage %i would display as zero',
    (used) => {
      const plans = getUsageConfig().extractor({
        code: true,
        data: {
          account: { total_available: 10_000_000 },
          labels: { key_quota: 'Key 额度' },
          name: '测试',
          total_used: used,
          unlimited_quota: true,
        },
      })
      expect(plans).toEqual([
        {
          isValid: true,
          planName: 'Account Balance',
          remaining: 20,
          unit: 'USD',
          extra: 'Key 额度 ∞ · 测试',
        },
      ])
    }
  )

  test('keeps exhausted finite keys at zero', () => {
    const plans = getUsageConfig().extractor({
      code: true,
      data: {
        total_available: 0,
        total_used: 0,
        total_granted: 0,
        unlimited_quota: false,
      },
    })
    expect(plans).toMatchObject([
      { planName: 'Key Quota', remaining: 0, total: 0 },
    ])
  })

  test('uses the CC Switch infinity convention for unlimited keys', () => {
    const result = getUsageConfig().extractor({
      code: true,
      data: {
        account: {
          total_available: 10_000_000,
        },
        name: 'Unlimited key',
        total_used: 500_000,
        unlimited_quota: true,
      },
    })

    const plans = structuredClone(result) as Array<Record<string, unknown>>
    assert.equal(plans.length, 2)
    assert.equal(plans[0].remaining, 20)
    expect(plans[1].planName).toBe('Key Quota ∞')
    assert.equal(plans[1].total, -1)
    assert.equal(plans[1].used, 1)
    assert.equal('remaining' in plans[1], false)
  })

  test('uses the server quota conversion instead of a fixed divisor', () => {
    const result = getUsageConfig().extractor({
      code: true,
      data: {
        quota_per_unit: 1_000_000,
        account: { total_available: 8_000_000 },
        name: 'Custom quota key',
        total_granted: 4_000_000,
        total_used: 1_000_000,
        total_available: 3_000_000,
        unlimited_quota: false,
      },
    })

    expect(result).toEqual([
      {
        isValid: true,
        planName: 'Account Balance',
        remaining: 8,
        unit: 'USD',
      },
      {
        isValid: true,
        planName: 'Key Quota',
        total: 4,
        used: 1,
        remaining: 3,
        unit: 'USD',
        extra: 'Custom quota key',
      },
    ])
  })

  test('does not report a fake zero balance for an older endpoint', () => {
    const result = getUsageConfig().extractor({
      code: true,
      data: {
        name: 'Unlimited key',
        total_used: 82_000_000,
        unlimited_quota: true,
      },
    })

    const plans = structuredClone(result) as Array<Record<string, unknown>>
    assert.equal(plans.length, 1)
    assert.equal(plans[0].planName, 'Key Quota ∞')
    assert.equal(plans[0].used, 164)
  })
})
