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

export const qqBotSettingsSchema = z.object({
  enabled: z.boolean(),
  disabled_commands: z.array(z.string()),
  disabled_notifications: z.array(z.string()),
  app_id: z.string().trim().max(128),
  app_secret: z.string().trim().max(1024),
  managed_groups: z.array(z.string()),
  groups: z.string().trim().max(8192),
  notify_groups: z.string().trim().max(2048),
  ai_admission_enabled: z.boolean(),
  admission_groups: z.string().trim().max(2048),
  group_remarks: z.record(z.string(), z.string().trim().max(64)),
  chat_model: z.string().trim().max(256),
  chat_key: z.string().trim().max(1024),
  chat_source: z.enum(['disabled', 'builtin', 'external']),
  chat_protocol: z.enum(['chat_completions', 'responses', 'messages']),
  chat_reasoning_effort: z.enum(['low', 'medium', 'high']),
  chat_base_url: z.string().trim().max(2048),
  chat_token_id: z.number().int().nonnegative(),
})

export type QQBotFormValues = z.infer<typeof qqBotSettingsSchema>

export type QQBotSettings = Omit<
  QQBotFormValues,
  | 'app_secret'
  | 'chat_key'
  | 'managed_groups'
  | 'group_remarks'
  | 'disabled_commands'
  | 'disabled_notifications'
> & {
  disabled_commands?: string[]
  disabled_notifications?: string[]
  managed_groups?: string[]
  group_remarks?: Record<string, string>
  revision: string
  app_secret_configured: boolean
  chat_key_configured: boolean
  legacy_chat_key: boolean
  callback_path: string
}

export function qqGroupIDs(value: string) {
  return [
    ...new Set(
      value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ]
}

export function managedQQGroups(settings: QQBotSettings) {
  return [
    ...new Set([
      ...(settings.managed_groups ?? []),
      ...qqGroupIDs(settings.groups),
    ]),
  ]
}
