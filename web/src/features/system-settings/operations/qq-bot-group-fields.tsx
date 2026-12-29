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
  RefreshIcon,
  Settings01Icon,
  Delete02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  experimental_streamedQuery as streamedQuery,
  useQuery,
} from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { ComboboxInput } from '@/components/ui/combobox-input'
import { FormField } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { SettingsSwitchField } from '../components/settings-form-layout'
import {
  managedQQGroups,
  qqGroupIDs,
  type QQBotFormValues,
  type QQBotSettings,
} from './lib/qq-bot-settings'

type GroupInfo = {
  status: 'available' | 'permission_required' | 'rate_limited' | 'unavailable'
  name?: string
  member_count?: number
}

export function QQBotGroupFields(props: {
  settings: QQBotSettings
  children: ReactNode
}) {
  const { t, i18n } = useTranslation()
  const form = useFormContext<QQBotFormValues>()
  const userID = useAuthStore((state) => state.auth.user?.id)
  const [appID, groups, remarks, notify, admission, managed, source, model] =
    useWatch({
      control: form.control,
      name: [
        'app_id',
        'groups',
        'group_remarks',
        'notify_groups',
        'admission_groups',
        'managed_groups',
        'chat_source',
        'chat_model',
      ],
    })
  const [draft, setDraft] = useState<{
    ids: string[]
    remarks: Record<string, string>
  } | null>(null)
  const [pendingID, setPendingID] = useState('')
  const open = draft !== null
  const canDiscover =
    props.settings.enabled && appID.trim() === props.settings.app_id
  const query = useQuery({
    queryKey: ['qq-bot-discovered-groups', userID, props.settings.revision],
    enabled: open && canDiscover,
    refetchInterval: open && canDiscover ? 5000 : false,
    gcTime: 0,
    meta: { errorToast: false },
    queryFn: async ({ signal }) => {
      const response = await api.get<{ success: boolean; data: string[] }>(
        '/api/option/qqbot/discovered-groups',
        { signal }
      )
      return requireServerSuccess(response.data).data
    },
  })
  const sameApp =
    !props.settings.app_id || appID.trim() === props.settings.app_id
  const allowedIDs = sameApp ? qqGroupIDs(groups) : []
  const allowed = new Set(allowedIDs)
  const discovered = canDiscover ? (query.data ?? []) : []
  // Only IDs acknowledged by the server are eligible. Typing and editing
  // remarks must never cause lookups or restart the current request.
  const known = canDiscover
    ? [...new Set([...managedQQGroups(props.settings), ...discovered])].sort()
    : []
  const details = useQuery({
    queryKey: ['qq-bot-group-info', userID, props.settings.revision, known],
    enabled: known.length > 0,
    staleTime: 300_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
    queryFn: streamedQuery<GroupInfo & { id: string }>({
      async *streamFn({ signal }) {
        for (const id of known) {
          const response = await api.get<{ success: boolean; data: GroupInfo }>(
            '/api/option/qqbot/group-info',
            {
              signal,
              params: { app_id: props.settings.app_id, group_openid: id },
            }
          )
          const info = requireServerSuccess(response.data).data
          yield { id, ...info }
          if (
            info.status === 'permission_required' ||
            info.status === 'rate_limited'
          ) {
            break
          }
        }
      },
    }),
    refetchInterval: (query) =>
      query.state.data?.some((item) => item.status === 'rate_limited')
        ? 60_000
        : false,
  })
  const byID = new Map(details.data?.map((info) => [info.id, info]))
  const memberLabel = (count: number) =>
    t('Members · {{number}}', {
      number: formatNumber(count, toIntlLocale(i18n.language)),
    })
  const options = discovered
    .filter((id) => !draft?.ids.includes(id))
    .map((value) => {
      const info = byID.get(value)
      return {
        value,
        label: info?.name
          ? [
              info.name,
              info.member_count != null && memberLabel(info.member_count),
              value,
            ]
              .filter(Boolean)
              .join(' · ')
          : value,
      }
    })
  const groupOptions = (sameApp ? managed : []).map((value) => {
    const remark =
      sameApp && Object.hasOwn(remarks, value) ? remarks[value] : ''
    const label = remark.trim() || byID.get(value)?.name || value
    return { value, label, hint: label !== value ? value : undefined, remark }
  })
  const searchableGroups = new Map(
    groupOptions.map(({ value, remark }) => [
      value,
      [value, remark, byID.get(value)?.name].join(' ').toLowerCase(),
    ])
  )
  const searchGroups = (id: string, query: string) =>
    searchableGroups.get(id)?.includes(query.trim().toLowerCase()) ?? false
  let notice: string | undefined
  if (details.data?.some((item) => item.status === 'permission_required')) {
    notice = t(
      'QQ has not granted this bot access to group details. You can add a remark instead.'
    )
  } else if (details.data?.some((item) => item.status === 'rate_limited')) {
    notice = t('QQ group lookup is rate limited. Retrying in a minute.')
  } else if (
    details.isError ||
    details.data?.some((item) => item.status === 'unavailable')
  ) {
    notice = t(
      'Some QQ group details are unavailable. You can still add remarks.'
    )
  }
  const submitting = form.formState.isSubmitting
  const discoveredLabel = t('Select a discovered QQ group')
  let status: string | undefined
  if (!canDiscover) {
    status = t('Enable and save the QQ bot to discover groups.')
  } else if (open) {
    if (query.isPending) status = t('Loading...')
    else if (query.isError) status = t('Failed to load discovered QQ groups.')
    else if (options.length === 0) {
      status = t('Mention the bot in a QQ group to discover it.')
    }
  }

  const change = { shouldDirty: true, shouldValidate: true }
  function setAllowed(ids: string[]) {
    const next = new Set(ids)
    form.setValue('groups', ids.join(','), change)
    form.setValue(
      'notify_groups',
      qqGroupIDs(notify)
        .filter((id) => next.has(id))
        .join(','),
      change
    )
    form.setValue(
      'admission_groups',
      qqGroupIDs(admission)
        .filter((id) => next.has(id))
        .join(','),
      change
    )
  }

  const candidate = pendingID.trim()
  let candidateError: string | undefined
  if (candidate && draft) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(candidate)) {
      candidateError = t('Enter a valid group OpenID.')
    } else if (draft.ids.includes(candidate)) {
      candidateError = t('This group is already in the list.')
    } else if ([...draft.ids, candidate].join(',').length > 8192) {
      candidateError = t('The group list is full.')
    }
  }
  const allowedOptions = groupOptions.filter((option) =>
    allowed.has(option.value)
  )
  const admissionGroups = qqGroupIDs(admission).filter((id) => allowed.has(id))
  const canUseAI =
    admissionGroups.length > 0 && source !== 'disabled' && !!model.trim()
  const fields = [
    {
      name: 'groups',
      label: t('Allowed QQ groups'),
      options: groupOptions,
      selected: allowedIDs,
      description: t(
        'Manage the group list and remarks, then select the groups where the bot can reply.'
      ),
    },
    {
      name: 'notify_groups',
      label: t('QQ notification groups'),
      options: allowedOptions,
      selected: qqGroupIDs(notify).filter((id) => allowed.has(id)),
      description: t(
        'Select groups for channel, pricing, and model availability notices. Leave empty to disable.'
      ),
    },
    {
      name: 'admission_groups',
      label: t('QQ groups with automatic admission'),
      options: allowedOptions,
      selected: admissionGroups,
      description: t(
        'Make the bot a group admin and subscribe to GROUP_JOIN_REQUEST. Use 网站用户名 or 站点用户名 as the only question. Accept a username or a matching email and user ID. This does not verify ownership.'
      ),
    },
  ] as const

  return (
    <>
      <div className='flex items-center justify-between gap-2'>
        {props.children}
        <Button
          type='button'
          variant='outline'
          size='sm'
          disabled={submitting || !sameApp}
          onClick={() => {
            setPendingID('')
            setDraft({ ids: managed, remarks })
          }}
        >
          <HugeiconsIcon
            icon={Settings01Icon}
            data-icon='inline-start'
            aria-hidden='true'
          />
          {t('Manage')}
        </Button>
      </div>
      {!sameApp && (
        <p className='text-destructive text-xs' role='alert'>
          {t(
            'Saving a different App ID clears the current group list and remarks.'
          )}
        </p>
      )}
      <div className='grid grid-cols-1 items-start gap-4 @min-[72rem]:grid-cols-2'>
        {fields.map(({ name, label, options, selected, description }) => (
          <div
            key={name}
            className={
              name === 'groups'
                ? 'col-span-full grid min-w-0 grid-cols-1 gap-2'
                : 'grid min-w-0 grid-cols-1 gap-2'
            }
          >
            <Label htmlFor={name}>{label}</Label>
            <MultiSelect
              id={name}
              aria-label={label}
              placeholder={t('Select QQ groups')}
              showTrigger
              className='[&_[data-slot=combobox-chip]]:max-w-full'
              options={options}
              filter={searchGroups}
              selected={selected}
              onChange={(ids) =>
                name === 'groups'
                  ? setAllowed(ids)
                  : form.setValue(name, ids.join(','), change)
              }
              maxVisibleChips={3}
              disabled={submitting || options.length === 0}
            />
            {form.formState.errors[name] && (
              <p role='alert' className='text-destructive text-xs'>
                {t('Select fewer QQ groups.')}
              </p>
            )}
            <p className='text-muted-foreground text-xs leading-5 wrap-anywhere'>
              {description}
            </p>
          </div>
        ))}
      </div>
      <FormField
        control={form.control}
        name='ai_admission_enabled'
        render={({ field }) => (
          <SettingsSwitchField
            controlId='qq-bot-ai-admission'
            checked={canUseAI && field.value}
            disabled={submitting || !canUseAI}
            onCheckedChange={field.onChange}
            className='border-t pt-4 pb-0'
            label={t('AI-assisted admission')}
            description={
              canUseAI
                ? t(
                    'After masking recognized account details, the bot may send unmatched answers to the model provider for a fee. The server checks the account locally.'
                  )
                : t(
                    'Select a group for automatic admission and configure a model in AI Chat first.'
                  )
            }
          />
        )}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setDraft(null)
        }}
        title={t('QQ group management')}
        description={t(
          'Apply your changes, then save the settings on the main page.'
        )}
        bodyClassName='grid gap-4'
        initialFocus={false}
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              onClick={() => setDraft(null)}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='button'
              disabled={!!candidate}
              onClick={() => {
                if (!draft) return
                form.setValue('managed_groups', draft.ids, change)
                form.setValue('group_remarks', draft.remarks, change)
                setAllowed(allowedIDs.filter((id) => draft.ids.includes(id)))
                setDraft(null)
              }}
            >
              {t('Apply')}
            </Button>
          </>
        }
      >
        {draft && (
          <>
            <div className='grid gap-2'>
              <div className='flex items-center justify-between gap-2'>
                <Label htmlFor='qq-discovered'>{t('Discover QQ groups')}</Label>
                <Button
                  type='button'
                  size='sm'
                  variant='ghost'
                  disabled={!canDiscover || query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  <HugeiconsIcon
                    icon={RefreshIcon}
                    data-icon='inline-start'
                    aria-hidden='true'
                  />
                  {t('Refresh')}
                </Button>
              </div>
              <div className='flex items-center gap-2'>
                <ComboboxInput
                  id='qq-discovered'
                  aria-label={discoveredLabel}
                  placeholder={t('Select a group or enter its OpenID')}
                  allowCustomValue
                  maxLength={128}
                  options={options}
                  value={pendingID}
                  onValueChange={setPendingID}
                />
                <Button
                  type='button'
                  variant='outline'
                  disabled={!candidate || !!candidateError}
                  onClick={() => {
                    setDraft({ ...draft, ids: [...draft.ids, candidate] })
                    setPendingID('')
                  }}
                >
                  {t('Add')}
                </Button>
              </div>
              {candidateError && (
                <p role='alert' className='text-destructive text-xs'>
                  {candidateError}
                </p>
              )}
              {status && !candidate && (
                <p
                  role='status'
                  className='text-muted-foreground text-xs leading-5'
                >
                  {status}
                </p>
              )}
              {notice && (
                <p
                  role='status'
                  className='text-muted-foreground text-xs leading-5'
                >
                  {notice}
                </p>
              )}
            </div>
            {draft.ids.length > 0 && (
              <div className='divide-y rounded-xl border px-3'>
                {draft.ids.map((id) => {
                  const info = byID.get(id)
                  const remark = Object.hasOwn(draft.remarks, id)
                    ? draft.remarks[id]
                    : ''
                  return (
                    <div
                      key={id}
                      className='flex min-w-0 items-center gap-2 py-3'
                    >
                      <div className='flex min-w-0 flex-1 flex-wrap items-center gap-2'>
                        <div className='grid min-w-0 flex-1 basis-56 gap-1'>
                          {info?.name && (
                            <div className='flex flex-wrap items-center gap-x-2'>
                              <span className='text-sm font-medium wrap-anywhere'>
                                {info.name}
                              </span>
                              {info.member_count != null && (
                                <span className='text-muted-foreground text-xs'>
                                  {memberLabel(info.member_count)}
                                </span>
                              )}
                            </div>
                          )}
                          <code className='text-muted-foreground text-xs break-all'>
                            {id}
                          </code>
                        </div>
                        <Input
                          className='min-w-0 flex-1 basis-40'
                          aria-label={`${t('Group remark')} · ${id}`}
                          placeholder={t('Group remark')}
                          maxLength={64}
                          value={remark}
                          onChange={(event) => {
                            const next = {
                              ...draft.remarks,
                              [id]: event.target.value,
                            }
                            if (!event.target.value) delete next[id]
                            setDraft({ ...draft, remarks: next })
                          }}
                        />
                      </div>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-sm'
                        aria-label={`${t('Remove')} · ${id}`}
                        onClick={() => {
                          const next = { ...draft.remarks }
                          delete next[id]
                          setDraft({
                            ids: draft.ids.filter((group) => group !== id),
                            remarks: next,
                          })
                        }}
                      >
                        <HugeiconsIcon icon={Delete02Icon} aria-hidden='true' />
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </Dialog>
    </>
  )
}
