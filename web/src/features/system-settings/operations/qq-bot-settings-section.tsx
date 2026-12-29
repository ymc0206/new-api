import { zodResolver } from '@hookform/resolvers/zod'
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
import {
  AiChat02Icon,
  Link01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, MessageSquareText, Settings2, Terminal } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Form, FormField } from '@/components/ui/form'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useStatus } from '@/hooks/use-status'
import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import {
  getServerErrorStatus,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  SettingsForm,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import {
  managedQQGroups,
  qqBotSettingsSchema,
  qqGroupIDs,
  type QQBotFormValues,
  type QQBotSettings,
} from './lib/qq-bot-settings'
import { QQBotChatFields, QQBotTextField } from './qq-bot-chat-fields'
import {
  QQBotCommandFields,
  QQBotNotificationFields,
} from './qq-bot-command-fields'
import { QQBotGroupFields } from './qq-bot-group-fields'

const settingsPath = '/api/option/qqbot'
const queryKey = ['qq-bot-settings']
type SettingsResponse = { success: boolean; data: QQBotSettings }

export function QQBotSettingsSection() {
  const { t } = useTranslation()
  const authBootstrapState = useAuthStore((state) => state.auth.bootstrapState)
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await api.get<SettingsResponse>(settingsPath, { signal })
      return requireServerSuccess(response.data).data
    },
    enabled: authBootstrapState !== 'checking',
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => {
      if (failureCount >= 2) return false
      const status = getServerErrorStatus(error)
      return status === undefined || status === 401 || status >= 500
    },
    retryDelay: (attempt) => Math.min(250 * 2 ** attempt, 1000),
  })

  return (
    <SettingsSection title={t('QQ Bot')}>
      {query.isPending && <LoadingState />}
      {!query.data && query.isError && (
        <ErrorState
          title={t('Failed to load settings')}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.data && (
        <Tabs defaultValue='settings' className='min-w-0 gap-5'>
          <TabsList
            aria-label={t('QQ Bot')}
            className='max-w-full flex-wrap group-data-horizontal/tabs:h-auto'
          >
            <TabsTrigger value='settings' className='h-8 px-3'>
              <Settings2 aria-hidden='true' className='hidden sm:block' />
              {t('General Settings')}
            </TabsTrigger>
            <TabsTrigger value='chat' className='h-8 px-3'>
              <MessageSquareText
                aria-hidden='true'
                className='hidden sm:block'
              />
              {t('AI Chat')}
            </TabsTrigger>
            <TabsTrigger value='commands' className='h-8 px-3'>
              <Terminal aria-hidden='true' className='hidden sm:block' />
              {t('Command control')}
            </TabsTrigger>
            <TabsTrigger value='notifications' className='h-8 px-3'>
              <Bell aria-hidden='true' className='hidden sm:block' />
              {t('Notification control')}
            </TabsTrigger>
          </TabsList>
          <QQBotSettingsForm key={query.data.revision} settings={query.data} />
        </Tabs>
      )}
    </SettingsSection>
  )
}

function QQBotHeading(props: { icon: typeof Link01Icon; title: string }) {
  return (
    <h3 className='flex items-center gap-2 text-base font-semibold'>
      <HugeiconsIcon
        icon={props.icon}
        className='text-primary size-5'
        aria-hidden='true'
      />
      {props.title}
    </h3>
  )
}

function QQBotSettingsForm(props: { settings: QQBotSettings }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { status } = useStatus()
  const serverAddress = status?.server_address
  const origin =
    typeof serverAddress === 'string' && serverAddress.startsWith('https://')
      ? serverAddress.replace(/\/+$/, '')
      : window.location.origin
  const callbackUrl = origin + props.settings.callback_path
  const form = useForm<QQBotFormValues>({
    resolver: zodResolver(qqBotSettingsSchema),
    defaultValues: {
      enabled: props.settings.enabled,
      disabled_commands: [...(props.settings.disabled_commands ?? [])].sort(),
      disabled_notifications: [
        ...(props.settings.disabled_notifications ?? []),
      ].sort(),
      app_id: props.settings.app_id,
      app_secret: '',
      managed_groups: managedQQGroups(props.settings),
      groups: props.settings.groups,
      notify_groups: props.settings.notify_groups ?? '',
      ai_admission_enabled: props.settings.ai_admission_enabled ?? false,
      admission_groups: props.settings.admission_groups ?? '',
      group_remarks: props.settings.group_remarks ?? {},
      chat_model: props.settings.chat_model,
      chat_key: '',
      chat_source: props.settings.chat_source ?? 'disabled',
      chat_protocol: props.settings.chat_protocol ?? 'chat_completions',
      chat_reasoning_effort: qqBotSettingsSchema.shape.chat_reasoning_effort
        .catch('low')
        .parse(props.settings.chat_reasoning_effort),
      chat_base_url: props.settings.chat_base_url ?? '',
      chat_token_id: props.settings.chat_token_id ?? 0,
    },
  })
  const save = useMutation({
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
    mutationFn: async (values: QQBotFormValues) => {
      const sameApp =
        !props.settings.app_id || values.app_id === props.settings.app_id
      const managed = new Set(sameApp ? values.managed_groups : [])
      const allowed = new Set(
        qqGroupIDs(values.groups).filter((id) => managed.has(id))
      )
      const selected = (ids: string) =>
        qqGroupIDs(ids)
          .filter((id) => allowed.has(id))
          .join(',')
      const admissionGroups = selected(values.admission_groups)
      const response = await api.put<SettingsResponse>(settingsPath, {
        ...values,
        managed_groups: [...managed],
        groups: [...allowed].join(','),
        notify_groups: selected(values.notify_groups),
        admission_groups: admissionGroups,
        ai_admission_enabled:
          values.ai_admission_enabled &&
          !!admissionGroups &&
          values.chat_source !== 'disabled' &&
          !!values.chat_model,
        group_remarks: Object.fromEntries(
          Object.entries(values.group_remarks).filter(
            ([id, remark]) => managed.has(id) && remark
          )
        ),
        revision: props.settings.revision,
      })
      return requireServerSuccess(response.data).data
    },
  })
  const submit = form.handleSubmit(async (values) => {
    try {
      const updated = await save.mutateAsync(values)
      queryClient.setQueryData(queryKey, updated)
      toast.success(t('Settings updated successfully'))
    } catch (error) {
      handleServerError(error)
    } finally {
      save.reset()
    }
  })

  return (
    <Form {...form}>
      <SettingsForm onSubmit={submit} className='@container'>
        <TabsContent value='settings' keepMounted>
          <div
            role='group'
            aria-label={t('QQ Bot')}
            className='grid grid-cols-1 gap-y-6 @min-[52rem]:grid-cols-2'
          >
            <section
              aria-label={t('QQ connection')}
              className='flex min-w-0 flex-col gap-4 @min-[52rem]:pr-6'
            >
              <QQBotHeading icon={Link01Icon} title={t('QQ connection')} />
              <FormField
                control={form.control}
                name='enabled'
                render={({ field }) => (
                  <SettingsSwitchField
                    controlId='enable-qq-bot'
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    label={t('Enable QQ Bot')}
                    disabled={form.formState.isSubmitting}
                    className='py-0'
                  />
                )}
              />

              <div className='grid items-start gap-4 @md:grid-cols-2'>
                <QQBotTextField
                  name='app_id'
                  label={t('QQ Bot App ID')}
                  maxLength={128}
                />
                <QQBotTextField
                  name='app_secret'
                  label={t('QQ Bot App Secret')}
                  maxLength={1024}
                  secret
                  configured={props.settings.app_secret_configured}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-2'>
                <span className='text-sm font-medium'>{t('Webhook URL')}</span>
                <div className='bg-muted/60 flex min-w-0 items-center gap-2 rounded-lg py-1 pr-1 pl-3'>
                  <code className='min-w-0 flex-1 text-xs break-all'>
                    {callbackUrl}
                  </code>
                  <CopyButton value={callbackUrl} />
                </div>
                <p className='text-muted-foreground text-xs leading-5 wrap-anywhere'>
                  {t(
                    'Register the HTTPS webhook in QQ Open Platform. Subscribe to GROUP_AT_MESSAGE_CREATE for group chat and C2C_MESSAGE_CREATE for private account linking.'
                  )}
                </p>
              </div>
            </section>
            <section
              aria-label={t('QQ group management')}
              className='flex min-w-0 flex-col gap-4 border-t pt-5 @min-[52rem]:border-t-0 @min-[52rem]:border-l @min-[52rem]:pt-0 @min-[52rem]:pl-6'
            >
              <QQBotGroupFields settings={props.settings}>
                <QQBotHeading
                  icon={UserGroupIcon}
                  title={t('QQ group management')}
                />
              </QQBotGroupFields>
            </section>
          </div>
        </TabsContent>
        <TabsContent value='chat' keepMounted>
          <div className='grid min-w-0 gap-4 @min-[52rem]:grid-cols-2 @min-[52rem]:gap-x-12'>
            <QQBotHeading icon={AiChat02Icon} title={t('AI Chat')} />
            <QQBotChatFields settings={props.settings} />
          </div>
        </TabsContent>
        <TabsContent value='commands'>
          <QQBotCommandFields />
        </TabsContent>
        <TabsContent value='notifications'>
          <QQBotNotificationFields />
        </TabsContent>
        <SettingsPageFormActions
          onSave={() => void submit()}
          onReset={() => form.reset()}
          isSaving={form.formState.isSubmitting}
          isSaveDisabled={!form.formState.isDirty}
          isResetDisabled={!form.formState.isDirty}
        />
      </SettingsForm>
    </Form>
  )
}
