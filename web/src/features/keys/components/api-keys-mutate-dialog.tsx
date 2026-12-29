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
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQuery } from '@tanstack/react-query'
import {
  KeyRound,
  Layers3,
  Network,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  WalletCards,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useFieldArray,
  useForm,
  type SubmitErrorHandler,
} from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import {
  SideDrawerSection,
  SideDrawerSectionHeader,
  sideDrawerSwitchItemClassName,
} from '@/components/drawer-layout'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getTokenGroupMetrics } from '@/features/performance-metrics/api'
import { getResetPeriodOptions } from '@/features/subscriptions/constants'
import { RelatedPolicyLink } from '@/features/system-settings/request-policies/related-policy-link'
import { useStatus } from '@/hooks/use-status'
import { getUserModels, getUserGroups } from '@/lib/api'
import {
  formatQuotaWithCurrency,
  getCurrencyDisplay,
  getCurrencyLabel,
} from '@/lib/currency'
import { formatTimestamp } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import {
  requireServerSuccess,
  translateServerText,
} from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  batchUpdateApiKeys,
  createApiKey,
  updateApiKey,
  getApiKey,
  getTokenAutoGroups,
  getSmartRoutingTemplates,
} from '../api'
import { DEFAULT_GROUP, ERROR_MESSAGES, SUCCESS_MESSAGES } from '../constants'
import {
  canConfigureGroupRouteCooldown,
  getApiKeyFormSchema,
  getAutomaticGroupRoutePriorities,
  type ApiKeyFormValues,
  getApiKeyFormDefaultValues,
  transformFormDataToPayload,
  transformFormDataToBatchPayload,
  transformApiKeyToFormDefaults,
} from '../lib'
import type { ApiKey, ApiKeyBatchField } from '../types'
import {
  ApiKeyGroupCombobox,
  type ApiKeyGroupOption,
} from './api-key-group-combobox'
import { useApiKeys } from './api-keys-provider'
import { AutoGroupOrderEditor } from './auto-group-order-editor'
import { RoutingTemplatePreview } from './routing-template-preview'

type ApiKeyMutateDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentRow?: ApiKey
  initialGroup?: string
  onCreateSuccess?: () => void
  batchIds?: number[]
  onBatchSuccess?: () => void
}

function getFormErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  const message = (error as { message?: unknown }).message
  return typeof message === 'string' ? message : undefined
}

export function ApiKeysMutateDialog({
  open,
  onOpenChange,
  currentRow,
  initialGroup,
  onCreateSuccess,
  batchIds,
  onBatchSuccess,
}: ApiKeyMutateDialogProps) {
  const { t } = useTranslation()
  const isBatch = batchIds !== undefined
  const [batchFields, setBatchFields] = useState<ApiKeyBatchField[]>([])
  const [batchStatus, setBatchStatus] = useState(2)
  const isUpdate = !!currentRow
  const currentRowId = currentRow?.id
  const { triggerRefresh } = useApiKeys()
  const { status, loading: statusLoading } = useStatus()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [autoSortGroupRoutes, setAutoSortGroupRoutes] = useState(false)
  const autoTemplateApplied = useRef(false)
  const manualRoutePrioritiesRef = useRef(new Map<string, number>())
  const enabledRouteCooldownsRef = useRef(new Map<string, number>())
  const [initializedTarget, setInitializedTarget] = useState<string | null>(
    null
  )
  const defaultUseAutoGroup = status?.default_use_auto_group === true

  // Fetch models
  const { data: modelsData } = useQuery({
    queryKey: ['user-models'],
    queryFn: async () => requireServerSuccess(await getUserModels()),
    enabled: open,
    staleTime: 0,
  })

  // Fetch groups
  const {
    data: groupsData,
    isFetched: groupsFetched,
    isFetching: groupsFetching,
  } = useQuery({
    queryKey: ['user-groups'],
    queryFn: async () => requireServerSuccess(await getUserGroups()),
    enabled: open,
    staleTime: 0,
    refetchInterval: open ? 60_000 : false,
  })

  const {
    data: apiKeyData,
    isFetched: apiKeyFetched,
    isFetching: apiKeyFetching,
  } = useQuery({
    queryKey: ['api-key', currentRowId],
    queryFn: async () =>
      requireServerSuccess(await getApiKey(currentRowId ?? 0)),
    enabled: open && isUpdate && currentRowId !== undefined,
    staleTime: 0,
  })

  const {
    data: autoGroupsData,
    isFetched: autoGroupsFetched,
    isFetching: autoGroupsFetching,
  } = useQuery({
    queryKey: ['token-auto-groups'],
    queryFn: async () => requireServerSuccess(await getTokenAutoGroups()),
    enabled: open,
    staleTime: 0,
  })

  const { data: smartRoutingTemplatesData } = useQuery({
    queryKey: ['token-smart-routing-templates'],
    queryFn: async () => requireServerSuccess(await getSmartRoutingTemplates()),
    enabled: open,
    staleTime: 0,
  })

  const { data: groupMetricsData } = useQuery({
    queryKey: ['token-group-metrics', 24],
    queryFn: async () => requireServerSuccess(await getTokenGroupMetrics()),
    enabled: open,
    staleTime: 60_000,
    refetchInterval: open ? 60_000 : false,
    retry: false,
    meta: { errorToast: false },
  })
  const groupMetrics = useMemo(
    () =>
      new Map(
        (groupMetricsData?.data.groups ?? []).map((group) => [
          group.group,
          group,
        ])
      ),
    [groupMetricsData]
  )

  const models = modelsData?.data || []
  const groupsRaw = groupsData?.data
  const groups = useMemo<ApiKeyGroupOption[]>(
    () =>
      Object.entries(groupsRaw ?? {})
        .map(([key, info]) => ({
          value: key,
          label: key,
          desc: info.desc ? translateServerText(t, info.desc) : key,
          vendor: info.vendor,
          performance: groupMetrics.get(key),
          ratio: info.ratio,
          baseRatio: info.base_ratio,
          scheduleEnabled: info.schedule_enabled,
          scheduleActive: info.schedule_active,
          order: info.order,
        }))
        .sort(
          (a, b) =>
            (a.order ?? Number.MAX_SAFE_INTEGER) -
              (b.order ?? Number.MAX_SAFE_INTEGER) ||
            a.label.localeCompare(b.label)
        ),
    [groupsRaw, groupMetrics, t]
  )
  const groupSelectOptions = useMemo<ApiKeyGroupOption[]>(
    () => [{ value: DEFAULT_GROUP, label: t('Follow user group') }, ...groups],
    [groups, t]
  )
  const routableGroups = useMemo(
    () => groups.filter((group) => group.value !== 'auto'),
    [groups]
  )
  const backendHasAuto = groups.some((g) => g.value === 'auto')
  const availableAutoGroupNames = useMemo(
    () => groups.filter((group) => group.value !== 'auto').map((g) => g.value),
    [groups]
  )
  const globalAutoGroups = useMemo(() => {
    const available = new Set(availableAutoGroupNames)
    return (autoGroupsData?.data?.groups || []).filter((group) =>
      available.has(group)
    )
  }, [autoGroupsData, availableAutoGroupNames])
  const globalAutoGroupOptions = useMemo(() => {
    const groupsByValue = new Map(groups.map((group) => [group.value, group]))
    return globalAutoGroups.flatMap((group) => {
      const option = groupsByValue.get(group)
      return option ? [option] : []
    })
  }, [globalAutoGroups, groups])
  const maxAutoGroups =
    Number.isInteger(autoGroupsData?.data?.max_count) &&
    Number(autoGroupsData?.data?.max_count) > 0
      ? Number(autoGroupsData?.data?.max_count)
      : 5
  const smartRoutingTemplates = useMemo(
    () => smartRoutingTemplatesData?.data || [],
    [smartRoutingTemplatesData]
  )
  const schema = useMemo(
    () =>
      getApiKeyFormSchema(t, maxAutoGroups, isBatch ? batchFields : undefined),
    [t, maxAutoGroups, isBatch, batchFields]
  )

  const form = useForm<ApiKeyFormValues>({
    resolver: zodResolver(schema),
    defaultValues: getApiKeyFormDefaultValues(),
  })
  const routeFields = useFieldArray({
    control: form.control,
    name: 'group_routes',
  })

  // Load existing data when updating
  useEffect(() => {
    if (!open) {
      autoTemplateApplied.current = false
      form.reset(
        getApiKeyFormDefaultValues(defaultUseAutoGroup && backendHasAuto)
      )
      setBatchFields([])
      setBatchStatus(2)
      setInitializedTarget(null)
      return
    }
    if (
      !groupsFetched ||
      groupsFetching ||
      !autoGroupsFetched ||
      autoGroupsFetching
    ) {
      return
    }
    if (isUpdate && (!apiKeyFetched || apiKeyFetching)) return
    if (!isUpdate && statusLoading) return

    const target = isUpdate && currentRow ? `update:${currentRow.id}` : 'create'
    if (initializedTarget === target) return
    setAutoSortGroupRoutes(false)
    setAdvancedOpen(isBatch)
    manualRoutePrioritiesRef.current.clear()
    enabledRouteCooldownsRef.current.clear()
    if (isUpdate && currentRow) {
      if (apiKeyData?.success && apiKeyData.data) {
        form.reset(
          transformApiKeyToFormDefaults(
            apiKeyData.data,
            availableAutoGroupNames,
            maxAutoGroups
          )
        )
        setInitializedTarget(target)
      }
    } else {
      const defaults = getApiKeyFormDefaultValues(
        defaultUseAutoGroup && backendHasAuto
      )
      if (!isBatch && initialGroup) {
        defaults.group = groups.some((option) => option.value === initialGroup)
          ? initialGroup
          : ''
        defaults.cross_group_retry = defaults.group === 'auto'
      }
      form.reset(defaults)
      setInitializedTarget(target)
    }
  }, [
    open,
    isBatch,
    isUpdate,
    currentRow,
    initialGroup,
    groups,
    form,
    defaultUseAutoGroup,
    statusLoading,
    backendHasAuto,
    groupsFetched,
    groupsFetching,
    autoGroupsFetched,
    autoGroupsFetching,
    apiKeyData,
    apiKeyFetched,
    apiKeyFetching,
    availableAutoGroupNames,
    maxAutoGroups,
    initializedTarget,
  ])

  const formTarget =
    isUpdate && currentRow ? `update:${currentRow.id}` : 'create'
  const isFormInitialized = initializedTarget === formTarget
  const selectedGroup = form.watch('group')
  const followUserGroup = form.watch('follow_user_group')

  // Clear stale selections after group permissions change; never pick for the user.
  useEffect(() => {
    if (!open || groups.length === 0) return
    const currentGroup = selectedGroup
    if (currentGroup && !groups.some((g) => g.value === currentGroup)) {
      form.setValue('group', '')
      if (currentGroup === 'auto') {
        form.setValue('auto_groups', [])
        form.setValue('auto_groups_mode', 'inherit')
        form.setValue('cross_group_retry', false)
      }
    }
    const currentRoutes = form.getValues('group_routes') || []
    currentRoutes.forEach((route, index) => {
      if (
        route.group &&
        !routableGroups.some((group) => group.value === route.group)
      ) {
        form.setValue(`group_routes.${index}.group`, '')
      }
    })
  }, [open, groups, routableGroups, form, selectedGroup])

  const savedKey = apiKeyData?.data
  const quotaEdited = !!form.formState.dirtyFields.remain_quota_dollars
  const onSubmit = async (data: ApiKeyFormValues) => {
    if (
      isSubmitting ||
      (isBatch &&
        (batchFields.length === 0 ||
          batchIds.length === 0 ||
          batchIds.length > 100))
    ) {
      return
    }
    setIsSubmitting(true)
    try {
      const basePayload = transformFormDataToPayload(data)

      if (isBatch && batchIds) {
        const result = await batchUpdateApiKeys(
          batchIds,
          transformFormDataToBatchPayload(data, batchFields, batchStatus)
        )
        if (result.success) {
          toast.success(
            t('Successfully updated {{count}} API key(s)', {
              count: result.data ?? batchIds.length,
            })
          )
          onBatchSuccess?.()
          onOpenChange(false)
          triggerRefresh()
        } else {
          handleServerError(result, t(ERROR_MESSAGES.UPDATE_FAILED))
        }
      } else if (isUpdate && currentRow) {
        const result = await updateApiKey({
          ...basePayload,
          // A legacy key has a live balance but no stored limit. Don't turn
          // that snapshot into a refill when editing unrelated fields.
          quota_limit:
            quotaEdited ||
            data.reset_quota ||
            data.quota_reset_period !== 'never' ||
            savedKey?.unlimited_quota
              ? basePayload.remain_quota
              : (savedKey?.quota_limit ?? 0),
          id: currentRow.id,
        })
        if (result.success) {
          toast.success(t(SUCCESS_MESSAGES.API_KEY_UPDATED))
          onOpenChange(false)
          triggerRefresh()
        } else {
          handleServerError(result, t(ERROR_MESSAGES.UPDATE_FAILED))
        }
      } else {
        // Create mode - handle batch creation
        const count = data.tokenCount || 1
        let successCount = 0

        for (let i = 0; i < count; i++) {
          const result = await createApiKey({
            ...basePayload,
            name:
              i === 0 && data.name
                ? data.name
                : `${data.name || 'default'}-${Math.random().toString(36).slice(2, 8)}`,
          })
          if (result.success) {
            successCount++
          } else {
            handleServerError(result, t(ERROR_MESSAGES.CREATE_FAILED))
            break
          }
        }

        if (successCount > 0) {
          toast.success(
            t('Successfully created {{count}} API Key(s)', {
              count: successCount,
            })
          )
          onOpenChange(false)
          triggerRefresh()
          onCreateSuccess?.()
        }
      }
    } catch (error) {
      handleServerError(error, t(ERROR_MESSAGES.UNEXPECTED))
    } finally {
      setIsSubmitting(false)
    }
  }

  const onInvalid: SubmitErrorHandler<ApiKeyFormValues> = () => {
    toast.error(t('Please fix the highlighted fields before saving'))
  }

  const handleSetExpiry = (months: number, days: number, hours: number) => {
    if (months === 0 && days === 0 && hours === 0) {
      form.setValue('expired_time', null)
      return
    }

    const now = new Date()
    now.setMonth(now.getMonth() + months)
    now.setDate(now.getDate() + days)
    now.setHours(now.getHours() + hours)

    form.setValue('expired_time', now)
  }

  const { meta: currencyMeta } = getCurrencyDisplay()
  const currencyLabel = getCurrencyLabel()
  const tokensOnly = currencyMeta.kind === 'tokens'
  const quotaLabel = t('Quota ({{currency}})', { currency: currencyLabel })
  const quotaPlaceholder = tokensOnly
    ? t('Enter quota in tokens')
    : t('Enter quota in {{currency}}', { currency: currencyLabel })
  const autoGroupsMode = form.watch('auto_groups_mode')
  const unlimitedQuota = form.watch('unlimited_quota')
  const resetOptions = getResetPeriodOptions(t).filter(
    (option) => option.value !== 'custom'
  )
  const resetPeriod = form.watch('quota_reset_period')
  const groupRouteEnabled = form.watch('group_route_enabled')
  const groupRoutes = form.watch('group_routes') || []
  const selectedSmartRoutingTemplateId = form.watch('routing_template_id')
  const selectedSmartRoutingTemplate = smartRoutingTemplates.find(
    (template) => template.id === selectedSmartRoutingTemplateId
  )
  const selectedSmartRoutingTemplateIsApplied = !!selectedSmartRoutingTemplateId
  let routingMode = 'single'
  if (selectedSmartRoutingTemplateIsApplied) routingMode = 'template'
  else if (groupRouteEnabled) routingMode = 'groups'
  const templateRoutes = [
    ...(selectedSmartRoutingTemplate?.group_routes ?? groupRoutes),
  ].sort((a, b) => b.priority - a.priority)
  const modelLimits = form.watch('model_limits') ?? []
  const templateModels = selectedSmartRoutingTemplate
    ? (selectedSmartRoutingTemplate.model_limits ?? [])
    : modelLimits

  const applySmartRoutingTemplate = (templateId: string) => {
    const template = smartRoutingTemplates.find(
      (candidate) => candidate.id === templateId
    )
    if (!template) return
    autoTemplateApplied.current = true
    form.setValue('routing_template_id', template.id, { shouldDirty: true })
    form.setValue('model_limits', template.model_limits || [], {
      shouldDirty: true,
    })
    setAutoSortGroupRoutes(false)
    manualRoutePrioritiesRef.current.clear()
    enabledRouteCooldownsRef.current.clear()
    routeFields.replace(
      template.group_routes.map((route) => ({
        ...route,
        enabled: route.enabled !== false,
      }))
    )
    form.setValue('group_route_enabled', true, {
      shouldDirty: true,
      shouldValidate: true,
    })
    form.setValue('group_route_sticky', template.group_route_sticky, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  // When the administrator has configured templates, a newly created key
  // starts from the first available template. Users can still choose another
  // template before submitting, but never need to build the route manually.
  useEffect(() => {
    if (
      !open ||
      isBatch ||
      isUpdate ||
      initialGroup ||
      initializedTarget !== 'create' ||
      autoTemplateApplied.current ||
      selectedSmartRoutingTemplateId ||
      smartRoutingTemplates.length === 0
    ) {
      return
    }

    const template = smartRoutingTemplates[0]
    autoTemplateApplied.current = true
    if (!template) return

    form.setValue('routing_template_id', template.id)
    form.setValue('model_limits', template.model_limits || [])
    setAutoSortGroupRoutes(false)
    manualRoutePrioritiesRef.current.clear()
    enabledRouteCooldownsRef.current.clear()
    routeFields.replace(
      template.group_routes.map((route) => ({
        ...route,
        enabled: route.enabled !== false,
      }))
    )
    form.setValue('group_route_enabled', true, {
      shouldDirty: false,
      shouldValidate: true,
    })
    form.setValue('group_route_sticky', template.group_route_sticky, {
      shouldDirty: false,
      shouldValidate: true,
    })
  }, [
    open,
    isBatch,
    isUpdate,
    initialGroup,
    initializedTarget,
    selectedSmartRoutingTemplateId,
    smartRoutingTemplates,
    routeFields,
    form,
  ])
  const cooldownUnavailable = !canConfigureGroupRouteCooldown(groupRoutes)
  const groupRoutesMessage = getFormErrorMessage(
    form.formState.errors.group_routes
  )

  const nextRoutePriority = () => {
    const priorities =
      form.getValues('group_routes')?.map((route) => route.priority) || []
    if (priorities.length === 0) {
      return 1
    }
    return Math.max(Math.max(...priorities) - 1, 0)
  }
  const nextManualRoutePriority = () => {
    if (!autoSortGroupRoutes) return nextRoutePriority()
    const priorities = routeFields.fields.flatMap((field) => {
      const priority = manualRoutePrioritiesRef.current.get(field.id)
      return priority == null ? [] : [priority]
    })
    return priorities.length > 0 ? Math.max(Math.min(...priorities) - 1, 0) : 1
  }
  const setAutomaticRoutePriorities = () => {
    getAutomaticGroupRoutePriorities(routeFields.fields.length).forEach(
      (priority, index) => {
        form.setValue(`group_routes.${index}.priority`, priority, {
          shouldDirty: true,
          shouldValidate: true,
        })
      }
    )
  }
  const handleAutoSortGroupRoutes = (checked: boolean) => {
    if (checked) {
      const routes = form.getValues('group_routes') || []
      manualRoutePrioritiesRef.current = new Map(
        routeFields.fields.map((field, index) => [
          field.id,
          routes[index]?.priority ?? 1,
        ])
      )
      setAutoSortGroupRoutes(true)
      setAutomaticRoutePriorities()
      return
    }

    routeFields.fields.forEach((field, index) => {
      const priority = manualRoutePrioritiesRef.current.get(field.id)
      if (priority == null) return
      form.setValue(`group_routes.${index}.priority`, priority, {
        shouldDirty: true,
        shouldValidate: true,
      })
    })
    manualRoutePrioritiesRef.current.clear()
    setAutoSortGroupRoutes(false)
  }

  useEffect(() => {
    if (!autoSortGroupRoutes) return
    const currentFieldIds = new Set(routeFields.fields.map((field) => field.id))
    for (const fieldId of manualRoutePrioritiesRef.current.keys()) {
      if (!currentFieldIds.has(fieldId)) {
        manualRoutePrioritiesRef.current.delete(fieldId)
      }
    }

    const routes = form.getValues('group_routes') || []
    const knownPriorities = routeFields.fields.flatMap((field) => {
      const priority = manualRoutePrioritiesRef.current.get(field.id)
      return priority == null ? [] : [priority]
    })
    let nextPriority =
      knownPriorities.length > 0
        ? Math.max(Math.min(...knownPriorities) - 1, 0)
        : 1
    routeFields.fields.forEach((field, index) => {
      if (manualRoutePrioritiesRef.current.has(field.id)) return
      manualRoutePrioritiesRef.current.set(
        field.id,
        routes[index]?.priority ?? nextPriority
      )
      nextPriority = Math.max(nextPriority - 1, 0)
    })
    getAutomaticGroupRoutePriorities(routeFields.fields.length).forEach(
      (priority, index) => {
        form.setValue(`group_routes.${index}.priority`, priority, {
          shouldDirty: true,
          shouldValidate: true,
        })
      }
    )
  }, [autoSortGroupRoutes, form, routeFields.fields])

  const showBasic =
    !isBatch ||
    batchFields.some((field) =>
      ['name', 'status', 'expiration'].includes(field)
    )
  const showAdvanced =
    !isBatch ||
    batchFields.some((field) =>
      ['models', 'ips', 'quota_query'].includes(field)
    )
  const showTemplateMode =
    smartRoutingTemplates.length > 0 || selectedSmartRoutingTemplateIsApplied
  const showRouting = !isBatch || batchFields.includes('routing')
  const showSettings =
    showBasic || showAdvanced || batchFields.includes('quota')
  let title = isUpdate ? t('Update API Key') : t('Create API Key')
  let description = isUpdate
    ? t('Update the API key by providing necessary info.')
    : t('Add a new API key by providing necessary info.')
  if (isBatch) {
    title = t('Edit {{count}} API key(s)', { count: batchIds.length })
    description = t(
      'Only selected fields will be updated. Other settings stay unchanged.'
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => !isSubmitting && onOpenChange(nextOpen)}
      title={
        <>
          <span className='min-w-0 wrap-anywhere'>{title}</span>
          {currentRow?.name && (
            <span
              aria-hidden='true'
              className='text-muted-foreground max-w-[45%] truncate border-s ps-3 text-sm font-normal'
              title={currentRow.name}
            >
              {currentRow.name}
            </span>
          )}
        </>
      }
      titleClassName='flex min-w-0 items-center gap-3 text-base leading-6 font-semibold'
      description={description}
      descriptionClassName={isBatch ? undefined : 'sr-only'}
      contentClassName={cn(
        'w-[calc(100%-1.5rem)] max-w-none gap-0 overflow-hidden p-0 sm:w-[calc(100%-3rem)] sm:max-w-[1200px] sm:p-0 [&>[data-slot=dialog-body]]:mx-0 [&>[data-slot=dialog-close]]:top-3.5 [&>[data-slot=dialog-close]]:right-4',
        showRouting &&
          'lg:h-[min(736px,calc(100dvh-3rem))] lg:[&>[data-slot=dialog-body]]:flex-1 lg:[&>[data-slot=dialog-body]]:overflow-hidden',
        !showRouting && 'sm:max-w-2xl',
        !showSettings && showRouting && 'sm:max-w-3xl'
      )}
      headerClassName='border-border/70 border-b py-4 ps-4 pe-14 sm:ps-6'
      bodyClassName='p-0'
      footerClassName='border-border/70 bg-popover m-0 grid grid-cols-2 px-4 py-3 sm:m-0 sm:flex sm:px-6 sm:py-3'
      showCloseButton={!isSubmitting}
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            className='h-9 sm:min-w-20'
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            {t('Close')}
          </Button>
          <Button
            type='button'
            onClick={form.handleSubmit(onSubmit, onInvalid)}
            disabled={
              !isFormInitialized ||
              isSubmitting ||
              (isBatch &&
                (batchFields.length === 0 ||
                  batchIds.length === 0 ||
                  batchIds.length > 100))
            }
            className='h-auto min-h-9 w-full px-3 whitespace-normal sm:w-auto sm:px-5'
          >
            {isSubmitting ? t('Saving...') : t('Save changes')}
          </Button>
        </>
      }
    >
      <Form {...form}>
        <form
          id='api-key-form'
          onSubmit={form.handleSubmit(onSubmit, onInvalid)}
          aria-busy={!isFormInitialized}
          inert={!isFormInitialized || isSubmitting ? true : undefined}
          className='flex min-h-0 min-w-0 flex-col lg:h-full'
        >
          {isBatch && (
            <SideDrawerSection className='max-h-[32dvh] shrink-0 overflow-y-auto p-4 sm:px-6'>
              <SideDrawerSectionHeader title={t('Fields to update')} />
              <div
                className={cn(
                  'grid gap-3 sm:grid-cols-2',
                  showRouting && showSettings && 'lg:grid-cols-4'
                )}
              >
                {(
                  [
                    ['name', t('Name')],
                    ['status', t('Status')],
                    ['routing', t('Group Routing')],
                    ['expiration', t('Expiration Time')],
                    ['quota', t('Quota Settings')],
                    ['models', t('Model Limits')],
                    ['ips', t('IP Whitelist (supports CIDR)')],
                    ['quota_query', t('Allow querying user quota')],
                  ] satisfies [ApiKeyBatchField, string][]
                ).map(([field, label]) => (
                  <Label
                    key={field}
                    className='flex min-w-0 items-center gap-2'
                  >
                    <Checkbox
                      checked={batchFields.includes(field)}
                      onCheckedChange={(checked) => {
                        setBatchFields((previous) =>
                          checked
                            ? [...previous, field]
                            : previous.filter((value) => value !== field)
                        )
                        form.clearErrors()
                      }}
                    />
                    <span className='break-words'>{label}</span>
                  </Label>
                ))}
              </div>
            </SideDrawerSection>
          )}
          <div
            className={cn(
              'grid min-h-0 min-w-0 lg:flex-1',
              showRouting &&
                showSettings &&
                'lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]'
            )}
          >
            {showRouting && (
              <div
                data-slot='key-routing-panel'
                className='flex min-h-0 min-w-0 flex-col gap-3 p-4 sm:gap-4 sm:px-6 sm:py-5 lg:overflow-y-auto lg:overscroll-contain'
              >
                <div className='flex shrink-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between'>
                  <SideDrawerSectionHeader
                    className='items-center gap-2.5'
                    title={t('Group Routing')}
                    icon={<Layers3 className='size-4' />}
                    iconTone='info'
                  />
                  <Label className='sr-only' id='key-routing-mode-label'>
                    {t('Routing mode')}
                  </Label>
                  <RadioGroup
                    aria-labelledby='key-routing-mode-label'
                    value={routingMode}
                    onValueChange={(value) => {
                      autoTemplateApplied.current = true
                      if (value === 'template') {
                        const template = smartRoutingTemplates[0]
                        if (template) applySmartRoutingTemplate(template.id)
                        return
                      }
                      form.setValue('routing_template_id', '', {
                        shouldDirty: true,
                      })
                      form.setValue('group_route_enabled', value === 'groups', {
                        shouldDirty: true,
                      })
                      if (
                        value === 'groups' &&
                        routeFields.fields.length === 0
                      ) {
                        routeFields.append({
                          group: '',
                          priority: 1,
                          cooldown_seconds: 60,
                          enabled: true,
                        })
                      }
                    }}
                    className={cn(
                      'bg-muted dark:bg-background/70 grid max-w-full grid-cols-2 gap-1 rounded-xl p-1 sm:w-auto',
                      showTemplateMode && 'grid-cols-3'
                    )}
                  >
                    {[
                      {
                        value: 'template',
                        label: t('Use template'),
                        icon: Sparkles,
                      },
                      {
                        value: 'single',
                        label: t('Single group'),
                        icon: Layers3,
                      },
                      {
                        value: 'groups',
                        label: t('Group routing'),
                        icon: Network,
                      },
                    ].map(({ value, label, icon: Icon }) => {
                      if (value === 'template' && !showTemplateMode) return null
                      return (
                        <Label
                          key={value}
                          htmlFor={`key-routing-${value}`}
                          className={cn(
                            'text-muted-foreground hover:text-foreground has-focus-visible:ring-ring relative min-h-8 min-w-0 cursor-pointer justify-center gap-1.5 rounded-lg px-1.5 py-1.5 text-center transition-colors has-focus-visible:ring-2 sm:px-3',
                            routingMode === value &&
                              'bg-popover text-primary ring-border/60 shadow-sm ring-1 dark:bg-primary/15 dark:ring-primary/30'
                          )}
                        >
                          <RadioGroupItem
                            id={`key-routing-${value}`}
                            value={value}
                            className='sr-only absolute!'
                          />
                          <Icon
                            aria-hidden='true'
                            className='hidden size-4 shrink-0 sm:block'
                          />
                          <span className='min-w-0 text-sm leading-5 font-medium wrap-anywhere'>
                            {label}
                          </span>
                        </Label>
                      )
                    })}
                  </RadioGroup>
                </div>
                {selectedSmartRoutingTemplateIsApplied && (
                  <>
                    <div className='min-w-0 space-y-2'>
                      <Label htmlFor='key-routing-template-select'>
                        {t('Routing template')}
                      </Label>
                      <Select
                        value={selectedSmartRoutingTemplateId}
                        onValueChange={(templateId) => {
                          if (templateId) applySmartRoutingTemplate(templateId)
                        }}
                      >
                        <SelectTrigger
                          id='key-routing-template-select'
                          aria-label={t('Routing template')}
                          className='data-[size=default]:h-10'
                        >
                          <Sparkles
                            className='text-primary size-4'
                            aria-hidden='true'
                          />
                          <SelectValue>
                            <span className='truncate'>
                              {selectedSmartRoutingTemplate?.name ||
                                selectedSmartRoutingTemplateId}
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          <SelectGroup>
                            {smartRoutingTemplates.map((template) => (
                              <SelectItem key={template.id} value={template.id}>
                                {template.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {selectedSmartRoutingTemplate?.description && (
                        <p className='text-muted-foreground text-xs leading-5 wrap-anywhere'>
                          {selectedSmartRoutingTemplate.description}
                        </p>
                      )}
                    </div>
                    <RoutingTemplatePreview
                      routes={templateRoutes}
                      groups={groupsRaw}
                      models={templateModels}
                      sticky={
                        selectedSmartRoutingTemplate?.group_route_sticky ??
                        form.getValues('group_route_sticky') ??
                        false
                      }
                      unavailable={
                        apiKeyData?.data?.routing_template_available ===
                          false &&
                        apiKeyData.data.routing_template_id ===
                          selectedSmartRoutingTemplateId
                      }
                    />
                  </>
                )}
                {!selectedSmartRoutingTemplateIsApplied &&
                  groupRouteEnabled && (
                    <div className='flex flex-col gap-3'>
                      <SideDrawerSectionHeader
                        title={t('Group routing rules')}
                        description={t(
                          'Higher priority groups are tried first'
                        )}
                        icon={<Network className='size-4' />}
                      />
                      <FormField
                        control={form.control}
                        name='group_route_sticky'
                        render={({ field }) => (
                          <FormItem className={sideDrawerSwitchItemClassName()}>
                            <div className='flex flex-col gap-0.5'>
                              <FormLabel className='text-sm'>
                                {t('Group affinity')}
                              </FormLabel>
                              <FormDescription className='text-xs'>
                                {t(
                                  'After a fallback route succeeds, keep using that successful group until it fails.'
                                )}
                              </FormDescription>
                            </div>
                            <FormControl>
                              <Switch
                                disabled={!!selectedSmartRoutingTemplateId}
                                checked={!!field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <div className={sideDrawerSwitchItemClassName()}>
                        <div className='flex flex-col gap-0.5'>
                          <Label
                            htmlFor='api-key-auto-sort-group-routes'
                            className='text-sm'
                          >
                            {t('Automatic priority sorting')}
                          </Label>
                          <p className='text-muted-foreground text-xs'>
                            {t(
                              'Assign priorities from highest to lowest based on the group list order. Turning it off restores the previous manual priorities.'
                            )}
                          </p>
                        </div>
                        <Switch
                          disabled={!!selectedSmartRoutingTemplateId}
                          id='api-key-auto-sort-group-routes'
                          checked={autoSortGroupRoutes}
                          onCheckedChange={handleAutoSortGroupRoutes}
                        />
                      </div>
                      <div className='flex flex-col gap-3'>
                        {routeFields.fields.map((routeField, index) => (
                          <div
                            key={routeField.id}
                            className='border-border/70 bg-background/50 grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] sm:items-start'
                          >
                            <FormField
                              control={form.control}
                              name={`group_routes.${index}.group`}
                              render={({ field }) => (
                                <FormItem className='min-w-0 sm:col-span-2'>
                                  <FormLabel className='min-h-5'>
                                    {t('Group')}
                                  </FormLabel>
                                  <FormControl>
                                    <ApiKeyGroupCombobox
                                      options={routableGroups}
                                      value={field.value}
                                      onValueChange={field.onChange}
                                      placeholder={t('Select a group')}
                                      compact
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name={`group_routes.${index}.enabled`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel className='min-h-5'>
                                    {t('Status')}
                                  </FormLabel>
                                  <FormControl>
                                    <Switch
                                      disabled={
                                        !!selectedSmartRoutingTemplateId
                                      }
                                      checked={field.value !== false}
                                      onCheckedChange={field.onChange}
                                      className='my-[4px]'
                                      aria-label={t('Enabled')}
                                    />
                                  </FormControl>
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name={`group_routes.${index}.priority`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel className='min-h-5'>
                                    {t('Priority')}
                                  </FormLabel>
                                  <FormControl>
                                    <Input
                                      {...field}
                                      type='number'
                                      min='0'
                                      step='1'
                                      disabled={autoSortGroupRoutes}
                                      onChange={(e) =>
                                        field.onChange(
                                          Number.parseInt(e.target.value, 10) ||
                                            0
                                        )
                                      }
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name={`group_routes.${index}.cooldown_seconds`}
                              render={({ field }) => (
                                <FormItem>
                                  <div className='flex min-h-5 items-center justify-between gap-2'>
                                    <FormLabel
                                      className={cn(
                                        cooldownUnavailable &&
                                          'text-muted-foreground'
                                      )}
                                    >
                                      {t('Cooldown')}
                                    </FormLabel>
                                    <label className='text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs'>
                                      <span>{t('Disable cooldown')}</span>
                                      <Switch
                                        size='sm'
                                        checked={field.value === 0}
                                        disabled={
                                          !!selectedSmartRoutingTemplateId ||
                                          cooldownUnavailable
                                        }
                                        onCheckedChange={(checked) => {
                                          if (checked) {
                                            const currentValue =
                                              field.value ?? 60
                                            if (currentValue > 0) {
                                              enabledRouteCooldownsRef.current.set(
                                                routeField.id,
                                                currentValue
                                              )
                                            }
                                            field.onChange(0)
                                            return
                                          }
                                          field.onChange(
                                            enabledRouteCooldownsRef.current.get(
                                              routeField.id
                                            ) ?? 60
                                          )
                                        }}
                                      />
                                    </label>
                                  </div>
                                  <TooltipProvider delay={100}>
                                    <Tooltip>
                                      <TooltipTrigger
                                        render={<div className='w-full' />}
                                      >
                                        <FormControl>
                                          <Input
                                            {...field}
                                            type='number'
                                            min='0'
                                            max='31536000'
                                            step='1'
                                            disabled={
                                              cooldownUnavailable ||
                                              field.value === 0
                                            }
                                            onChange={(event) => {
                                              const value = Number.parseInt(
                                                event.target.value,
                                                10
                                              )
                                              const nextValue = Number.isNaN(
                                                value
                                              )
                                                ? 1
                                                : value
                                              field.onChange(nextValue)
                                              if (nextValue > 0) {
                                                enabledRouteCooldownsRef.current.set(
                                                  routeField.id,
                                                  nextValue
                                                )
                                              }
                                            }}
                                          />
                                        </FormControl>
                                      </TooltipTrigger>
                                      {cooldownUnavailable ? (
                                        <TooltipContent
                                          side='top'
                                          className='max-w-xs'
                                        >
                                          {t(
                                            'Add and enable at least two group routing rules to configure cooldown.'
                                          )}
                                        </TooltipContent>
                                      ) : null}
                                    </Tooltip>
                                  </TooltipProvider>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <div className='grid justify-items-start gap-2 sm:col-start-3 sm:row-start-2'>
                              <span
                                aria-hidden='true'
                                className='hidden min-h-5 sm:block'
                              />
                              <Button
                                type='button'
                                variant='outline'
                                size='icon'
                                onClick={() => routeFields.remove(index)}
                                aria-label={t('Remove group routing rule')}
                              >
                                <Trash2 className='size-4' />
                              </Button>
                            </div>
                          </div>
                        ))}

                        <Button
                          type='button'
                          variant='outline'
                          className='w-full justify-center gap-2'
                          onClick={() =>
                            routeFields.append({
                              group: '',
                              priority: nextManualRoutePriority(),
                              cooldown_seconds: 60,
                              enabled: true,
                            })
                          }
                        >
                          <Plus className='size-4' />
                          {t('Add group routing rule')}
                        </Button>
                        {groupRoutesMessage && (
                          <p className='text-destructive text-sm'>
                            {t(groupRoutesMessage)}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                {!selectedSmartRoutingTemplateIsApplied &&
                  !groupRouteEnabled && (
                    <>
                      <FormField
                        control={form.control}
                        name='group'
                        render={({ field }) => (
                          <FormItem className='flex min-h-0 flex-col gap-2 lg:min-h-64 lg:flex-1'>
                            <FormLabel className='sr-only'>
                              {t('Group')}
                            </FormLabel>
                            <FormControl>
                              <ApiKeyGroupCombobox
                                inline
                                options={groupSelectOptions}
                                value={
                                  followUserGroup
                                    ? DEFAULT_GROUP
                                    : field.value || undefined
                                }
                                onValueChange={(group) => {
                                  field.onChange(group)
                                  form.setValue(
                                    'follow_user_group',
                                    group === DEFAULT_GROUP,
                                    { shouldDirty: true }
                                  )
                                  form.setValue(
                                    'cross_group_retry',
                                    group === 'auto',
                                    { shouldDirty: true }
                                  )
                                }}
                                placeholder={t('Select a group')}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      {selectedGroup === 'auto' && (
                        <FormField
                          control={form.control}
                          name='auto_groups'
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>{t('Auto group order')}</FormLabel>
                              <FormDescription>
                                {t(
                                  'Choose and order the groups this API key will try.'
                                )}
                              </FormDescription>
                              <FormControl>
                                <AutoGroupOrderEditor
                                  value={field.value}
                                  mode={autoGroupsMode}
                                  options={groups}
                                  globalOptions={globalAutoGroupOptions}
                                  maxCount={maxAutoGroups}
                                  onChange={(value) => {
                                    form.setValue(
                                      'auto_groups_mode',
                                      value.mode,
                                      {
                                        shouldDirty: true,
                                        shouldValidate: false,
                                      }
                                    )
                                    form.setValue(
                                      'auto_groups',
                                      value.groups.slice(0, maxAutoGroups),
                                      {
                                        shouldDirty: true,
                                        shouldValidate: true,
                                      }
                                    )
                                  }}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      )}

                      {selectedGroup === 'auto' && (
                        <FormField
                          control={form.control}
                          name='cross_group_retry'
                          render={({ field }) => (
                            <FormItem
                              className={sideDrawerSwitchItemClassName()}
                            >
                              <div className='flex flex-col gap-0.5'>
                                <FormLabel className='text-sm'>
                                  {t('Cross-group retry')}
                                </FormLabel>
                                <FormDescription className='line-clamp-2 text-xs sm:line-clamp-none'>
                                  {t(
                                    'When enabled, if channels in the current group fail, it will try channels in the next group in order.'
                                  )}
                                  <RelatedPolicyLink section='routing' />
                                </FormDescription>
                              </div>
                              <FormControl>
                                <Switch
                                  disabled={!!selectedSmartRoutingTemplateId}
                                  checked={!!field.value}
                                  onCheckedChange={field.onChange}
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      )}
                    </>
                  )}
              </div>
            )}
            <div
              data-slot='key-settings-panel'
              className={cn(
                'divide-border/70 flex min-h-0 min-w-0 flex-col divide-y px-4 sm:px-6 lg:overflow-y-auto lg:overscroll-contain',
                showRouting &&
                  'border-border/70 bg-muted/20 border-t lg:border-s lg:border-t-0 dark:bg-background/20',
                !showSettings && 'hidden'
              )}
            >
              {showBasic && (
                <SideDrawerSection className='shrink-0 gap-4 py-5 last:pb-5'>
                  <SideDrawerSectionHeader
                    className='min-h-10 items-center gap-2.5'
                    title={t('Basic Information')}
                    icon={<KeyRound className='size-4' />}
                    iconTone='info'
                  />
                  {isBatch && batchFields.includes('status') && (
                    <div className='space-y-2'>
                      <Label htmlFor='batch-key-status'>{t('Status')}</Label>
                      <Select
                        value={String(batchStatus)}
                        onValueChange={(value) => setBatchStatus(Number(value))}
                      >
                        <SelectTrigger id='batch-key-status'>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value='1'>{t('Enabled')}</SelectItem>
                          <SelectItem value='2'>{t('Disabled')}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div
                    className={cn(
                      'grid min-w-0 gap-3',
                      !isUpdate &&
                        !isBatch &&
                        'grid-cols-[minmax(0,1fr)_5.5rem]'
                    )}
                  >
                    {(!isBatch || batchFields.includes('name')) && (
                      <FormField
                        control={form.control}
                        name='name'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Name')}</FormLabel>
                            <FormControl>
                              <Input
                                {...field}
                                className='h-9'
                                placeholder={t('Enter a name')}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                    {!isUpdate && !isBatch && (
                      <FormField
                        control={form.control}
                        name='tokenCount'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Quantity')}</FormLabel>
                            <FormControl>
                              <Input
                                {...field}
                                type='number'
                                min='1'
                                className='h-9'
                                placeholder={t('Number of keys to create')}
                                onChange={(e) =>
                                  field.onChange(
                                    Number.parseInt(e.target.value, 10) || 1
                                  )
                                }
                              />
                            </FormControl>

                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                  {!isUpdate && !isBatch && (
                    <p className='text-muted-foreground -mt-2 text-xs leading-5'>
                      {t(
                        'Create multiple API keys at once (random suffix will be added to names)'
                      )}
                    </p>
                  )}

                  {(!isBatch || batchFields.includes('expiration')) && (
                    <FormField
                      control={form.control}
                      name='expired_time'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Expiration Time')}</FormLabel>
                          <div className='grid gap-2'>
                            <FormControl>
                              <DateTimePicker
                                value={field.value ?? undefined}
                                onChange={(date) =>
                                  field.onChange(date ?? null)
                                }
                                placeholder={t('Never expires')}
                                className='min-w-0 [&_input[type=time]]:w-24 sm:[&_input[type=time]]:w-32'
                              />
                            </FormControl>
                            <div className='grid grid-cols-4 gap-1.5'>
                              <Button
                                type='button'
                                variant='outline'
                                size='sm'
                                className='h-auto min-h-8 px-1 text-xs wrap-anywhere whitespace-normal'
                                onClick={() => handleSetExpiry(0, 0, 0)}
                              >
                                {t('Never')}
                              </Button>
                              <Button
                                type='button'
                                variant='outline'
                                size='sm'
                                className='h-auto min-h-8 px-1 text-xs wrap-anywhere whitespace-normal'
                                onClick={() => handleSetExpiry(1, 0, 0)}
                              >
                                {t('1 Month')}
                              </Button>
                              <Button
                                type='button'
                                variant='outline'
                                size='sm'
                                className='h-auto min-h-8 px-1 text-xs wrap-anywhere whitespace-normal'
                                onClick={() => handleSetExpiry(0, 1, 0)}
                              >
                                {t('1 Day')}
                              </Button>
                              <Button
                                type='button'
                                variant='outline'
                                size='sm'
                                className='h-auto min-h-8 px-1 text-xs wrap-anywhere whitespace-normal'
                                onClick={() => handleSetExpiry(0, 0, 1)}
                              >
                                {t('1 Hour')}
                              </Button>
                            </div>
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}
                </SideDrawerSection>
              )}
              {(!isBatch || batchFields.includes('quota')) && (
                <SideDrawerSection className='shrink-0 gap-4 py-5 last:pb-5'>
                  <SideDrawerSectionHeader
                    className='items-center gap-2.5'
                    title={t('Quota Settings')}
                    icon={<WalletCards className='size-4' />}
                    iconTone='success'
                  />
                  {!unlimitedQuota && (
                    <>
                      <FormField
                        control={form.control}
                        name='remain_quota_dollars'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{quotaLabel}</FormLabel>
                            <FormControl>
                              <Input
                                {...field}
                                type='number'
                                min={0}
                                step={tokensOnly ? 1 : 'any'}
                                placeholder={quotaPlaceholder}
                                onChange={(e) =>
                                  field.onChange(
                                    Number.parseFloat(e.target.value) || 0
                                  )
                                }
                              />
                            </FormControl>
                            <FormDescription>
                              {tokensOnly
                                ? t('Enter the quota amount in tokens')
                                : t('Enter the quota amount in {{currency}}', {
                                    currency: currencyLabel,
                                  })}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name='quota_reset_period'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Reset Period')}</FormLabel>
                            <Select
                              items={resetOptions}
                              value={field.value}
                              onValueChange={field.onChange}
                            >
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent alignItemWithTrigger={false}>
                                <SelectGroup>
                                  {resetOptions.map((option) => (
                                    <SelectItem
                                      key={option.value}
                                      value={option.value}
                                    >
                                      {option.label}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                            {resetPeriod !== 'never' && (
                              <FormDescription>
                                {t(
                                  'Resets at server midnight daily, on Mondays, or on the first of each month. Unused quota does not roll over.'
                                )}
                                {savedKey?.quota_reset_period === resetPeriod &&
                                  !!savedKey.quota_next_reset_at && (
                                    <span className='block'>
                                      {t('Next reset')}{' '}
                                      {formatTimestamp(
                                        savedKey.quota_next_reset_at
                                      )}
                                    </span>
                                  )}
                              </FormDescription>
                            )}
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      {isUpdate && savedKey && !savedKey.unlimited_quota && (
                        <FormField
                          control={form.control}
                          name='reset_quota'
                          render={({ field }) => (
                            <FormItem>
                              <div className='flex flex-wrap items-center justify-between gap-2'>
                                <span className='text-sm'>
                                  {t('Remaining')}{' '}
                                  {formatQuotaWithCurrency(
                                    savedKey.remain_quota
                                  )}
                                </span>
                                <FormControl>
                                  <Button
                                    type='button'
                                    size='sm'
                                    variant='outline'
                                    aria-pressed={field.value}
                                    onClick={() => field.onChange(!field.value)}
                                  >
                                    <RotateCcw aria-hidden='true' />
                                    {field.value ? t('Undo') : t('Reset quota')}
                                  </Button>
                                </FormControl>
                              </div>
                              <FormDescription>
                                {field.value || quotaEdited
                                  ? t(
                                      'Saving restores the entered quota. Usage history and wallet balance stay unchanged.'
                                    )
                                  : t(
                                      'Changing the limit or resetting restores the full quota on save.'
                                    )}
                              </FormDescription>
                            </FormItem>
                          )}
                        />
                      )}
                    </>
                  )}

                  <FormField
                    control={form.control}
                    name='unlimited_quota'
                    render={({ field }) => (
                      <FormItem
                        className={sideDrawerSwitchItemClassName(
                          'min-h-0 border-0 py-0'
                        )}
                      >
                        <div className='flex flex-col gap-0.5'>
                          <FormLabel className='text-sm'>
                            {t('Unlimited Quota')}
                          </FormLabel>
                          <FormDescription className='text-xs'>
                            {t('Enable unlimited quota for this API key')}
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch
                            checked={field.value}
                            onCheckedChange={(checked) => {
                              field.onChange(checked)
                              if (checked) form.setValue('reset_quota', false)
                            }}
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </SideDrawerSection>
              )}
              {showAdvanced && (
                <Collapsible
                  className='shrink-0'
                  open={advancedOpen}
                  onOpenChange={setAdvancedOpen}
                >
                  <SideDrawerSection className='shrink-0 gap-4 py-5 last:pb-5'>
                    <CollapsibleTrigger
                      render={
                        <button
                          type='button'
                          className='hover:text-primary focus-visible:ring-ring flex w-full cursor-pointer items-center gap-3 rounded-md text-start transition-colors focus-visible:ring-2'
                        />
                      }
                    >
                      <SideDrawerSectionHeader
                        className='flex-1 items-center gap-2.5'
                        title={t('Advanced Settings')}
                        description={t('Set API key access restrictions')}
                        icon={<Settings2 className='size-4' />}
                      />
                      <HugeiconsIcon
                        icon={ArrowDown01Icon}
                        strokeWidth={2}
                        aria-hidden='true'
                        className={cn(
                          'text-muted-foreground size-4 shrink-0 transition-transform duration-200',
                          advancedOpen && 'rotate-180'
                        )}
                      />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className='flex flex-col gap-4 pt-2'>
                        {(!isBatch || batchFields.includes('models')) &&
                          !selectedSmartRoutingTemplateIsApplied && (
                            <FormField
                              control={form.control}
                              name='model_limits'
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>{t('Model Limits')}</FormLabel>
                                  <FormControl>
                                    <MultiSelect
                                      disabled={
                                        !!selectedSmartRoutingTemplateId
                                      }
                                      options={models.map((m) => ({
                                        label: m,
                                        value: m,
                                      }))}
                                      selected={field.value}
                                      onChange={field.onChange}
                                      placeholder={t(
                                        'Select models (empty for allow all)'
                                      )}
                                    />
                                  </FormControl>
                                  <FormDescription>
                                    {t(
                                      'Limit which models can be used with this key'
                                    )}
                                  </FormDescription>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          )}

                        {(!isBatch || batchFields.includes('ips')) && (
                          <FormField
                            control={form.control}
                            name='allow_ips'
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>
                                  {t('IP Whitelist (supports CIDR)')}
                                </FormLabel>
                                <FormControl>
                                  <Textarea
                                    {...field}
                                    className='min-h-20 resize-none'
                                    placeholder={t(
                                      'One IP per line (empty for no restriction)'
                                    )}
                                    rows={3}
                                  />
                                </FormControl>
                                <FormDescription>
                                  {t(
                                    'Do not over-trust this feature. IP may be spoofed. Please use with nginx, CDN and other gateways.'
                                  )}
                                </FormDescription>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        )}

                        {(!isBatch || batchFields.includes('quota_query')) && (
                          <FormField
                            control={form.control}
                            name='allow_user_quota_query'
                            render={({ field }) => (
                              <FormItem
                                className={sideDrawerSwitchItemClassName(
                                  'min-h-0 border-0 py-0'
                                )}
                              >
                                <div className='flex flex-col gap-0.5'>
                                  <FormLabel className='text-sm'>
                                    {t('Allow querying user quota')}
                                  </FormLabel>
                                  <FormDescription className='text-xs'>
                                    {t(
                                      "When enabled, this API key can be used to check your account's remaining and used quota."
                                    )}
                                  </FormDescription>
                                </div>
                                <FormControl>
                                  <Switch
                                    checked={field.value}
                                    onCheckedChange={field.onChange}
                                  />
                                </FormControl>
                              </FormItem>
                            )}
                          />
                        )}
                      </div>
                    </CollapsibleContent>
                  </SideDrawerSection>
                </Collapsible>
              )}
            </div>
          </div>
        </form>
      </Form>
    </Dialog>
  )
}
