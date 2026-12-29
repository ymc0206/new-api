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
import { RefreshIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { PasswordInput } from '@/components/password-input'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { ComboboxInput } from '@/components/ui/combobox-input'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getApiKey, getApiKeys } from '@/features/keys/api'
import { API_KEY_STATUS } from '@/features/keys/constants'
import { api } from '@/lib/api'
import {
  getServerErrorMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { QQBotFormValues, QQBotSettings } from './lib/qq-bot-settings'

type TextFieldName =
  | 'app_id'
  | 'app_secret'
  | 'chat_base_url'
  | 'chat_key'
  | 'chat_model'

export function QQBotTextField(props: {
  name: TextFieldName
  label: string
  maxLength: number
  description?: string
  placeholder?: string
  secret?: boolean
  configured?: boolean
  url?: boolean
}) {
  const { t } = useTranslation()
  const form = useFormContext<QQBotFormValues>()
  return (
    <FormField
      control={form.control}
      name={props.name}
      render={({ field }) => (
        <FormItem className='min-w-0 content-start'>
          <FormLabel>{props.label}</FormLabel>
          <FormControl>
            {props.secret ? (
              <PasswordInput
                {...field}
                autoComplete='new-password'
                maxLength={props.maxLength}
                placeholder={props.configured ? t('Configured') : undefined}
                disabled={form.formState.isSubmitting}
              />
            ) : (
              <Input
                {...field}
                type={props.url ? 'url' : 'text'}
                maxLength={props.maxLength}
                placeholder={props.placeholder}
                disabled={form.formState.isSubmitting}
              />
            )}
          </FormControl>
          {props.description && (
            <FormDescription className='text-xs leading-5 wrap-anywhere'>
              {props.description}
            </FormDescription>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function QQBotChatFields(props: { settings: QQBotSettings }) {
  const { t } = useTranslation()
  const form = useFormContext<QQBotFormValues>()
  const source = useWatch({ control: form.control, name: 'chat_source' })
  const reasoningOptions = [
    { value: 'low', label: t('Low') },
    { value: 'medium', label: t('Medium') },
    { value: 'high', label: t('High') },
  ]
  const submitting = form.formState.isSubmitting
  const change = { shouldDirty: true }
  const sources = {
    disabled: t('Disabled'),
    builtin: t('Built-in'),
    external: t('External'),
  }
  const protocols = {
    chat_completions: t('OpenAI Chat Completions'),
    responses: t('OpenAI Responses'),
    messages: t('Anthropic Messages'),
  }
  return (
    <>
      <FormField
        control={form.control}
        name='chat_source'
        render={({ field }) => (
          <FormItem className='flex min-w-0 flex-wrap items-center gap-x-4 @min-[52rem]:justify-end'>
            <FormLabel>{t('Chat connection')}</FormLabel>
            <FormControl>
              <ToggleGroup
                value={[field.value]}
                disabled={submitting}
                aria-label={t('Chat connection')}
                className='max-w-full'
                variant='outline'
                onValueChange={(values) => {
                  const next = values[0] as
                    | QQBotFormValues['chat_source']
                    | undefined
                  if (!next || next === field.value) return
                  field.onChange(next)
                  form.setValue('ai_admission_enabled', false, change)
                  form.setValue('chat_reasoning_effort', 'low', change)
                  form.setValue('chat_token_id', 0, change)
                  form.setValue('chat_model', '', change)
                  form.setValue('chat_base_url', '', change)
                  form.setValue('chat_key', '', change)
                }}
              >
                {Object.entries(sources).map(([value, label]) => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className='aria-pressed:bg-primary/10 h-auto min-h-8 min-w-0 flex-auto py-1 wrap-anywhere whitespace-normal aria-pressed:font-semibold'
                  >
                    {label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </FormControl>
          </FormItem>
        )}
      />
      {source !== 'disabled' && (
        <FormField
          control={form.control}
          name='chat_protocol'
          render={({ field }) => (
            <FormItem className='min-w-0 content-start'>
              <FormLabel>{t('API protocol')}</FormLabel>
              <Select
                value={field.value}
                disabled={submitting}
                onValueChange={(value) => {
                  if (!value || value === field.value) return
                  field.onChange(value)
                  if (
                    source === 'builtin' &&
                    form.getValues('chat_token_id') > 0
                  ) {
                    form.setValue('chat_model', '', change)
                  }
                }}
              >
                <FormControl>
                  <SelectTrigger>
                    <SelectValue className='min-w-0 truncate'>
                      {protocols[field.value]}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {Object.entries(protocols).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormDescription className='text-xs leading-5 wrap-anywhere'>
                {t(
                  'The model provider may receive questions, attached images and recent messages from the same group member. Usage may incur charges.'
                )}
              </FormDescription>
            </FormItem>
          )}
        />
      )}
      {source !== 'disabled' && (
        <FormField
          control={form.control}
          name='chat_reasoning_effort'
          render={({ field }) => (
            <FormItem className='min-w-0 content-start'>
              <FormLabel>{t('Reasoning Effort')}</FormLabel>
              <Select
                value={field.value}
                items={reasoningOptions}
                disabled={submitting}
                onValueChange={(value) => {
                  if (value) field.onChange(value)
                }}
              >
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {reasoningOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormDescription className='text-xs leading-5 wrap-anywhere'>
                {t(
                  'Supported levels vary by model. Higher effort may increase latency and cost.'
                )}
              </FormDescription>
            </FormItem>
          )}
        />
      )}
      {source === 'builtin' && <QQBotBuiltinFields settings={props.settings} />}
      {source === 'external' && (
        <QQBotExternalFields settings={props.settings} />
      )}
    </>
  )
}

type ExternalModelRequest = Pick<
  QQBotFormValues,
  'chat_base_url' | 'chat_key' | 'chat_protocol'
>

function QQBotExternalFields(props: { settings: QQBotSettings }) {
  const { t } = useTranslation()
  const form = useFormContext<QQBotFormValues>()
  const [baseURL, key, protocol] = useWatch({
    control: form.control,
    name: ['chat_base_url', 'chat_key', 'chat_protocol'],
  })
  const input: ExternalModelRequest = {
    chat_base_url: baseURL.trim().replace(/\/+$/, ''),
    chat_key: key.trim(),
    chat_protocol: protocol,
  }
  const savedKey =
    props.settings.chat_key_configured &&
    input.chat_base_url === props.settings.chat_base_url
  const fetchModels = useMutation({
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
    mutationFn: async (request: ExternalModelRequest) => {
      const response = await api.post<{ success: boolean; data: string[] }>(
        '/api/option/qqbot/external-models',
        request
      )
      return requireServerSuccess(response.data).data
    },
  })
  const last = fetchModels.variables
  const isCurrent =
    last?.chat_base_url === input.chat_base_url &&
    last.chat_key === input.chat_key &&
    last.chat_protocol === input.chat_protocol
  const models = isCurrent ? (fetchModels.data ?? []) : []
  const submitting = form.formState.isSubmitting
  let status: string | undefined
  if (fetchModels.isPending) {
    status = t('Fetching models...')
  } else if (last && !isCurrent) {
    status = t(
      'Connection settings changed. Fetch models again to refresh the list.'
    )
  } else if (fetchModels.isError) {
    status = getServerErrorMessage(
      fetchModels.error,
      t('Failed to fetch models')
    )
  } else if (fetchModels.isSuccess && models.length === 0) {
    status = t('No models returned by the upstream')
  }

  return (
    <>
      <QQBotTextField
        name='chat_base_url'
        label={t('API Base URL')}
        maxLength={2048}
        placeholder='https://api.example.com/v1'
        url
      />
      <QQBotTextField
        name='chat_key'
        label={t('API Key')}
        maxLength={1024}
        secret
        configured={savedKey}
        description={t(
          'All allowed QQ groups use this key. Set a spending limit with the external provider before enabling chat.'
        )}
      />
      <FormField
        control={form.control}
        name='chat_model'
        render={({ field }) => (
          <FormItem className='col-span-full min-w-0 content-start'>
            <FormLabel>{t('Model')}</FormLabel>
            <div className='flex flex-wrap items-start gap-2'>
              <div className='min-w-0 flex-1 basis-40'>
                <FormControl>
                  {models.length > 0 ? (
                    <ComboboxInput
                      value={field.value}
                      onValueChange={field.onChange}
                      options={models.map((name) => ({
                        value: name,
                        label: name,
                      }))}
                      placeholder={t('Select Model')}
                      maxLength={256}
                      allowCustomValue
                      disabled={submitting}
                    />
                  ) : (
                    <Input {...field} maxLength={256} disabled={submitting} />
                  )}
                </FormControl>
              </div>
              <Button
                type='button'
                variant='outline'
                disabled={
                  submitting ||
                  fetchModels.isPending ||
                  !input.chat_base_url.startsWith('https://') ||
                  (!input.chat_key && !savedKey)
                }
                onClick={() => fetchModels.mutate(input)}
              >
                <HugeiconsIcon
                  icon={RefreshIcon}
                  data-icon='inline-start'
                  aria-hidden='true'
                />
                {t('Fetch Models')}
              </Button>
            </div>
            <FormMessage />
            {status && (
              <FormDescription
                className='text-xs leading-5 wrap-anywhere'
                role='status'
              >
                {status}
              </FormDescription>
            )}
          </FormItem>
        )}
      />
    </>
  )
}

const keyPageSize = 100

function QQBotBuiltinFields(props: { settings: QQBotSettings }) {
  const { t } = useTranslation()
  const form = useFormContext<QQBotFormValues>()
  const userID = useAuthStore((state) => state.auth.user?.id)
  const [tokenID, protocol] = useWatch({
    control: form.control,
    name: ['chat_token_id', 'chat_protocol'],
  })
  const keys = useInfiniteQuery({
    queryKey: ['qq-bot-api-keys', userID],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) =>
      requireServerSuccess(
        await getApiKeys({ p: pageParam, size: keyPageSize })
      ).data,
    getNextPageParam: (last, _pages, page) =>
      last && page * (last.page_size || keyPageSize) < last.total
        ? page + 1
        : undefined,
  })
  const items = keys.data?.pages.flatMap((page) => page?.items ?? []) ?? []
  const selected = useQuery({
    queryKey: ['qq-bot-api-key', userID, tokenID],
    queryFn: async () => requireServerSuccess(await getApiKey(tokenID)).data,
    enabled:
      tokenID > 0 &&
      !keys.isPending &&
      !items.some((key) => key.id === tokenID),
    retry: false,
    meta: { errorToast: false },
  })
  if (selected.data && !items.some((key) => key.id === selected.data?.id)) {
    items.unshift(selected.data)
  }
  const now = Math.floor(Date.now() / 1000)
  const keyOptions = items.map((key) => {
    let description: string | undefined
    if (
      key.status === API_KEY_STATUS.EXPIRED ||
      (key.expired_time !== -1 && key.expired_time < now)
    ) {
      description = t('Expired')
    } else if (key.status === API_KEY_STATUS.EXHAUSTED) {
      description = t('Exhausted')
    } else if (key.status !== API_KEY_STATUS.ENABLED) {
      description = t('Disabled')
    } else if (key.unlimited_quota) {
      description = t(
        'Set a quota limit for this API key before using it for QQ chat.'
      )
    } else if (key.remain_quota <= 0) {
      description = t('Exhausted')
    } else if (key.routing_template_available === false) {
      description = t('Routing template is unavailable')
    }
    return {
      value: String(key.id),
      label: key.name,
      description,
      disabled: !!description,
    }
  })
  const currentKey = keyOptions.find((key) => key.value === String(tokenID))
  const eligible = !!currentKey && !currentKey.disabled
  const options = useQuery({
    queryKey: ['qq-bot-chat-options', userID, tokenID, protocol],
    enabled: eligible,
    retry: false,
    meta: { errorToast: false },
    queryFn: async ({ signal }) => {
      const response = await api.get<{
        success: boolean
        data: { models: string[] }
      }>('/api/option/qqbot/chat-options', {
        signal,
        params: { token_id: tokenID, protocol },
      })
      return requireServerSuccess(response.data).data
    },
  })
  let keyError = currentKey?.description
  if (!currentKey && tokenID > 0 && (selected.isError || selected.isSuccess)) {
    keyError = t('The selected API key is unavailable.')
  } else if (eligible && options.isError) {
    keyError = getServerErrorMessage(
      options.error,
      t('The selected API key is unavailable.')
    )
  }
  const available = eligible && options.isSuccess && !options.isFetching
  const modelOptions = (options.data?.models ?? []).map((name) => ({
    value: name,
    label: name,
  }))
  const submitting = form.formState.isSubmitting
  return (
    <>
      <FormField
        control={form.control}
        name='chat_token_id'
        render={({ field }) => (
          <FormItem className='min-w-0 content-start'>
            <FormLabel>{t('API Key')}</FormLabel>
            <FormControl>
              <Combobox
                value={field.value ? String(field.value) : ''}
                options={keyOptions}
                disabled={submitting || keys.isPending}
                placeholder={t('Select API Key')}
                onValueChange={(value) => {
                  const id = Number(value)
                  if (!id || id === field.value) return
                  field.onChange(id)
                  form.setValue('chat_model', '', { shouldDirty: true })
                }}
              />
            </FormControl>
            {keyError ? (
              <p
                className='text-destructive text-xs leading-5 wrap-anywhere'
                role='alert'
              >
                {keyError}
              </p>
            ) : (
              <FormDescription className='text-xs leading-5 wrap-anywhere'>
                {t(
                  'All allowed QQ groups use this key. Choose a dedicated API key with a quota to limit their combined usage.'
                )}
              </FormDescription>
            )}
            {keys.hasNextPage && (
              <Button
                type='button'
                variant='link'
                size='sm'
                className='w-fit px-0'
                disabled={keys.isFetchingNextPage}
                onClick={() => void keys.fetchNextPage()}
              >
                {t('Load more')}
              </Button>
            )}
            {props.settings.legacy_chat_key &&
              !tokenID &&
              form.getValues('chat_model') && (
                <FormDescription className='text-xs leading-5 wrap-anywhere'>
                  {t(
                    'The previously configured key is active until you select a replacement.'
                  )}
                </FormDescription>
              )}
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name='chat_model'
        render={({ field }) => (
          <FormItem className='min-w-0 content-start'>
            <FormLabel>{t('Model')}</FormLabel>
            <FormControl>
              <Combobox
                value={field.value}
                options={modelOptions}
                disabled={submitting || !available || modelOptions.length === 0}
                placeholder={
                  available && !modelOptions.length
                    ? t('No available models')
                    : t('Select model')
                }
                onValueChange={(value) => field.onChange(value ?? '')}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}
