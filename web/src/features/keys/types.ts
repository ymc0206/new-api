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
import { z } from 'zod'

// ============================================================================
// API Key Schema & Types
// ============================================================================

export const apiKeyGroupRouteSchema = z.object({
  group: z.string(),
  priority: z.number(),
  cooldown_seconds: z.number(),
  enabled: z.boolean().optional(),
})

export type ApiKeyGroupRoute = z.infer<typeof apiKeyGroupRouteSchema>

export interface SmartRoutingTemplate {
  id: string
  name: string
  description?: string
  enabled: boolean
  group_routes: ApiKeyGroupRoute[]
  group_route_sticky: boolean
  model_limits?: string[]
  user_owned?: boolean
}

const routeStatusSchema = z.object({
  group: z.string().optional(),
  model: z.string().optional(),
  request_path: z.string().optional(),
  status: z.enum(['normal', 'cooling']).default('normal'),
  cooling: z.boolean().default(false),
  cooldown_until: z.number().optional(),
  cooldown_remaining_seconds: z.number().optional(),
})

export type RouteStatus = z.infer<typeof routeStatusSchema>

export const quotaResetPeriodSchema = z.enum([
  'never',
  'daily',
  'weekly',
  'monthly',
])

export const apiKeySchema = z.object({
  id: z.number(),
  name: z.string(),
  key: z.string(),
  status: z.number(), // 1: enabled, 2: disabled, 3: expired, 4: exhausted
  remain_quota: z.number(),
  quota_limit: z.number().optional(),
  quota_reset_period: quotaResetPeriodSchema.optional(),
  quota_next_reset_at: z.number().optional(),
  used_quota: z.number(),
  unlimited_quota: z.boolean(),
  expired_time: z.number(), // -1 for never expires
  created_time: z.number(),
  accessed_time: z.number(),
  group: z.string().nullish().default(''),
  auto_groups: z.array(z.string()).nullish().default(null),
  cross_group_retry: z
    .preprocess((v) => {
      if (v === 1) return true
      if (v === 0) return false
      return v
    }, z.boolean())
    .optional()
    .default(false),
  routing_template_id: z.string().nullish(),
  routing_template_name: z.string().optional(),
  routing_template_available: z.boolean().optional(),
  group_route_config: z.string().nullish().default(''),
  group_route_sticky: z.boolean().optional().default(false),
  model_limits_enabled: z.boolean(),
  model_limits: z.string().nullish().default(''),
  allow_ips: z.string().nullish().default(''),
  allow_user_quota_query: z.boolean().optional().default(false),
})

export type ApiKey = z.infer<typeof apiKeySchema>

// ============================================================================
// API Request/Response Types
// ============================================================================

export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}

export interface GetApiKeysParams {
  p?: number
  size?: number
}

export interface GetApiKeysResponse {
  success: boolean
  message?: string
  data?: {
    items: ApiKey[]
    total: number
    page: number
    page_size: number
  }
}

export interface SearchApiKeysParams {
  keyword?: string
  token?: string
  p?: number
  size?: number
}

export interface ApiKeyFormData {
  routing_template_id?: string
  name: string
  remain_quota: number
  quota_limit?: number
  quota_reset_period?: z.infer<typeof quotaResetPeriodSchema>
  reset_quota?: boolean
  expired_time: number
  unlimited_quota: boolean
  model_limits_enabled: boolean
  model_limits: string
  allow_ips: string
  allow_user_quota_query: boolean
  group: string
  follow_user_group?: boolean
  auto_groups: string[]
  cross_group_retry: boolean
  group_route_config: string
  group_route_sticky: boolean
}

export type ApiKeyBatchField =
  | 'name'
  | 'status'
  | 'routing'
  | 'expiration'
  | 'quota'
  | 'models'
  | 'ips'
  | 'quota_query'

export type ApiKeyBatchUpdate = Partial<ApiKeyFormData> & { status?: number }

export interface TokenAutoGroupsConfig {
  groups: string[]
  max_count: number
}

// ============================================================================
// Dialog Types
// ============================================================================

export type ApiKeysDialogType =
  | 'create'
  | 'update'
  | 'delete'
  | 'batch-delete'
  | 'route-detail'
  | 'cc-switch'
