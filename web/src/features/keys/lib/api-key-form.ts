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
import type { TFunction } from 'i18next'
import { z } from 'zod'

import { parseQuotaFromDollars, quotaUnitsToDollars } from '@/lib/format'

import { DEFAULT_GROUP } from '../constants'
import {
  apiKeyGroupRouteSchema,
  quotaResetPeriodSchema,
  type ApiKeyFormData,
  type ApiKey,
  type ApiKeyGroupRoute,
  type ApiKeyBatchField,
  type ApiKeyBatchUpdate,
} from '../types'

export function canConfigureGroupRouteCooldown(routes: ApiKeyGroupRoute[]) {
  return routes.filter((route) => route.enabled !== false).length >= 2
}

export function canDisableGroupRoute(
  routes: ApiKeyGroupRoute[],
  routeIndex: number
) {
  if (routes[routeIndex]?.enabled === false) return true
  return routes.filter((route) => route.enabled !== false).length > 1
}

// ============================================================================
// Form Schema
// ============================================================================

export function getApiKeyFormSchema(
  t: TFunction,
  maxAutoGroups = 5,
  batchFields?: ApiKeyBatchField[]
) {
  const autoGroupLimit =
    Number.isInteger(maxAutoGroups) && maxAutoGroups > 0 ? maxAutoGroups : 5
  const enabledGroupRouteSchema = apiKeyGroupRouteSchema.extend({
    group: z.string().min(1, t('Please select a group')),
    priority: z.number().int().min(0, t('Priority must be zero or greater')),
    cooldown_seconds: z
      .number()
      .int()
      .min(0, t('Cooldown must be zero or greater'))
      .max(31536000, t('Cooldown cannot exceed 31536000 seconds')),
  })

  return z
    .object({
      routing_template_id: z.string().optional(),
      name: z
        .string()
        .min(
          batchFields && !batchFields.includes('name') ? 0 : 1,
          t('Please enter a name')
        ),
      remain_quota_dollars: z.number().optional(),
      quota_reset_period: quotaResetPeriodSchema,
      reset_quota: z.boolean(),
      expired_time: z.date().nullable(),
      unlimited_quota: z.boolean(),
      model_limits: z.array(z.string()),
      allow_ips: z.string().optional(),
      allow_user_quota_query: z.boolean(),
      group: z.string().optional(),
      follow_user_group: z.boolean().optional(),
      auto_groups_mode: z.enum(['inherit', 'custom']),
      auto_groups: z.array(z.string()),
      cross_group_retry: z.boolean().optional(),
      group_route_enabled: z.boolean().optional(),
      group_route_sticky: z.boolean().optional(),
      group_routes: z.array(apiKeyGroupRouteSchema).optional(),
      tokenCount: z.number().min(1).optional(),
    })
    .superRefine((data, ctx) => {
      const validateRouting = !batchFields || batchFields.includes('routing')
      if (
        validateRouting &&
        !data.group_route_enabled &&
        data.group === 'auto'
      ) {
        if (
          data.auto_groups_mode === 'custom' &&
          data.auto_groups.length === 0
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t(
              'Select at least one Auto group or restore global Auto.'
            ),
          })
        }

        if (data.auto_groups.length > autoGroupLimit) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t('Select at most {{max}} Auto groups', {
              max: autoGroupLimit,
            }),
          })
        }

        if (new Set(data.auto_groups).size !== data.auto_groups.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t('Auto groups must not contain duplicates'),
          })
        }
      }

      if (
        (!batchFields || batchFields.includes('quota')) &&
        !data.unlimited_quota &&
        (data.remain_quota_dollars === undefined ||
          data.remain_quota_dollars < 0)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['remain_quota_dollars'],
          message: t('Quota must be zero or greater'),
        })
      }

      if (
        (!batchFields || batchFields.includes('quota')) &&
        !data.unlimited_quota &&
        (data.reset_quota || data.quota_reset_period !== 'never') &&
        parseQuotaFromDollars(data.remain_quota_dollars ?? 0) <= 0
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['remain_quota_dollars'],
          message: t('Quota must be a positive number'),
        })
      }

      if (!validateRouting || data.routing_template_id) return
      if (!data.group_route_enabled) {
        if (!data.group?.trim() && !data.follow_user_group) {
          ctx.addIssue({
            code: 'custom',
            path: ['group'],
            message: t('Please select a group'),
          })
        }
        return
      }

      if (!data.group_routes || data.group_routes.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['group_routes'],
          message: t('Please add at least one route group'),
        })
        return
      }

      if (!data.group_routes.some((route) => route.enabled !== false)) {
        ctx.addIssue({
          code: 'custom',
          path: ['group_routes'],
          message: t('Please enable at least one route group'),
        })
      }

      const groups = new Set<string>()
      data.group_routes.forEach((route, index) => {
        const result = enabledGroupRouteSchema.safeParse(route)
        if (!result.success) {
          result.error.issues.forEach((issue) => {
            ctx.addIssue({
              ...issue,
              path: ['group_routes', index, ...issue.path],
            })
          })
        }

        if (groups.has(route.group)) {
          ctx.addIssue({
            code: 'custom',
            path: ['group_routes', index, 'group'],
            message: t('Duplicate route group'),
          })
        }
        groups.add(route.group)
      })
    })
}

export type ApiKeyFormValues = z.infer<ReturnType<typeof getApiKeyFormSchema>>

// ============================================================================
// Form Defaults
// ============================================================================

export const API_KEY_FORM_DEFAULT_VALUES: ApiKeyFormValues = {
  routing_template_id: '',
  name: '',
  remain_quota_dollars: 10,
  quota_reset_period: 'never',
  reset_quota: false,
  expired_time: null,
  unlimited_quota: true,
  model_limits: [],
  allow_ips: '',
  allow_user_quota_query: true,
  group: DEFAULT_GROUP,
  auto_groups_mode: 'inherit',
  auto_groups: [],
  cross_group_retry: true,
  group_route_enabled: false,
  group_route_sticky: false,
  group_routes: [
    {
      group: DEFAULT_GROUP,
      priority: 1,
      cooldown_seconds: 60,
      enabled: true,
    },
  ],
  tokenCount: 1,
}

export function getApiKeyFormDefaultValues(
  defaultUseAutoGroup = false
): ApiKeyFormValues {
  return {
    ...API_KEY_FORM_DEFAULT_VALUES,
    group: defaultUseAutoGroup ? 'auto' : '',
    auto_groups_mode: 'inherit',
    auto_groups: [],
    cross_group_retry: defaultUseAutoGroup,
    group_routes: [
      { group: '', priority: 1, cooldown_seconds: 60, enabled: true },
    ],
  }
}

export function getAutomaticGroupRoutePriorities(count: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => count - index)
}

export function parseApiKeyGroupRouteConfig(
  config?: string | null
): ApiKeyGroupRoute[] {
  if (!config) {
    return []
  }
  try {
    const parsed = JSON.parse(config)
    const result = z.array(apiKeyGroupRouteSchema).safeParse(parsed)
    if (!result.success) {
      return []
    }
    return result.data
      .map((route) => ({
        ...route,
        enabled: route.enabled !== false,
      }))
      .sort((a, b) => b.priority - a.priority)
  } catch {
    return []
  }
}

// ============================================================================
// Form Data Transformation
// ============================================================================

/**
 * Transform form data to API payload
 */
export function transformFormDataToPayload(
  data: ApiKeyFormValues
): ApiKeyFormData {
  const groupRoutes = data.group_route_enabled ? data.group_routes || [] : []
  return {
    routing_template_id: data.routing_template_id || '',
    name: data.name,
    remain_quota: data.unlimited_quota
      ? 0
      : parseQuotaFromDollars(data.remain_quota_dollars || 0),
    expired_time: data.expired_time
      ? Math.floor(data.expired_time.getTime() / 1000)
      : -1,
    unlimited_quota: data.unlimited_quota,
    quota_reset_period: data.unlimited_quota
      ? 'never'
      : data.quota_reset_period,
    ...(!data.unlimited_quota && data.reset_quota ? { reset_quota: true } : {}),
    model_limits_enabled: data.model_limits.length > 0,
    model_limits: data.model_limits.join(','),
    allow_ips: data.allow_ips || '',
    allow_user_quota_query: data.allow_user_quota_query,
    ...(data.follow_user_group &&
    !data.group &&
    !data.group_route_enabled &&
    !data.routing_template_id
      ? { follow_user_group: true }
      : {}),
    group: data.group_route_enabled ? '' : data.group || '',
    auto_groups:
      !data.group_route_enabled &&
      data.group === 'auto' &&
      data.auto_groups_mode === 'custom'
        ? data.auto_groups
        : [],
    cross_group_retry:
      !data.group_route_enabled && data.group === 'auto'
        ? !!data.cross_group_retry
        : false,
    group_route_sticky: data.group_route_enabled
      ? !!data.group_route_sticky
      : false,
    group_route_config:
      groupRoutes.length > 0
        ? JSON.stringify(
            groupRoutes.map((route) => ({
              group: route.group,
              priority: route.priority,
              cooldown_seconds: route.cooldown_seconds,
              enabled: route.enabled !== false,
            }))
          )
        : '',
  }
}

export function transformFormDataToBatchPayload(
  data: ApiKeyFormValues,
  fields: ApiKeyBatchField[],
  status: number
): ApiKeyBatchUpdate {
  const payload = transformFormDataToPayload(data)
  const updates: ApiKeyBatchUpdate = {}
  if (fields.includes('name')) updates.name = payload.name
  if (fields.includes('status')) updates.status = status
  if (fields.includes('expiration')) updates.expired_time = payload.expired_time
  if (fields.includes('quota')) {
    updates.unlimited_quota = payload.unlimited_quota
    // Unlimited mode only changes the flag; retain each key's remaining quota.
    if (!payload.unlimited_quota) {
      updates.remain_quota = payload.remain_quota
      updates.quota_reset_period = payload.quota_reset_period
    }
  }
  if (fields.includes('routing')) {
    updates.routing_template_id = payload.routing_template_id
    updates.group = payload.group
    if (payload.follow_user_group) updates.follow_user_group = true
    updates.auto_groups = payload.auto_groups
    updates.cross_group_retry = payload.cross_group_retry
    updates.group_route_config = payload.group_route_config
    updates.group_route_sticky = payload.group_route_sticky
  }
  if (fields.includes('models')) {
    updates.model_limits_enabled = payload.model_limits_enabled
    updates.model_limits = payload.model_limits
  }
  if (fields.includes('ips')) updates.allow_ips = payload.allow_ips
  if (fields.includes('quota_query')) {
    updates.allow_user_quota_query = payload.allow_user_quota_query
  }
  return updates
}

/**
 * Transform API key data to form defaults
 */
export function transformApiKeyToFormDefaults(
  apiKey: ApiKey,
  availableAutoGroups: string[] = [],
  maxAutoGroups = 5
): ApiKeyFormValues {
  const groupRoutes = parseApiKeyGroupRouteConfig(apiKey.group_route_config)
  const availableSet = new Set(availableAutoGroups)
  const storedAutoGroups = apiKey.auto_groups ?? []
  const autoGroups = storedAutoGroups
    .filter((group) => availableSet.has(group))
    .slice(0, Math.max(0, maxAutoGroups))
  const autoGroupsMode = storedAutoGroups.length > 0 ? 'custom' : 'inherit'

  return {
    routing_template_id: apiKey.routing_template_id || '',
    name: apiKey.name,
    remain_quota_dollars: apiKey.unlimited_quota
      ? 0
      : quotaUnitsToDollars(
          apiKey.quota_limit || Math.max(0, apiKey.remain_quota)
        ),
    quota_reset_period: apiKey.quota_reset_period ?? 'never',
    reset_quota: false,
    expired_time:
      apiKey.expired_time > 0 ? new Date(apiKey.expired_time * 1000) : null,
    unlimited_quota: apiKey.unlimited_quota,
    model_limits: apiKey.model_limits
      ? apiKey.model_limits.split(',').filter(Boolean)
      : [],
    allow_ips: apiKey.allow_ips || '',
    allow_user_quota_query: !!apiKey.allow_user_quota_query,
    group:
      groupRoutes.length > 0 ? DEFAULT_GROUP : apiKey.group || DEFAULT_GROUP,
    follow_user_group:
      !apiKey.group &&
      !apiKey.group_route_config &&
      !apiKey.routing_template_id,
    auto_groups_mode: autoGroupsMode,
    auto_groups: autoGroups,
    cross_group_retry:
      groupRoutes.length > 0 ? false : !!apiKey.cross_group_retry,
    group_route_enabled: groupRoutes.length > 0,
    group_route_sticky:
      groupRoutes.length > 0 ? !!apiKey.group_route_sticky : false,
    group_routes:
      groupRoutes.length > 0
        ? groupRoutes
        : [
            {
              group: DEFAULT_GROUP,
              priority: 1,
              cooldown_seconds: 60,
              enabled: true,
            },
          ],
    tokenCount: 1,
  }
}
