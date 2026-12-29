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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { useNotificationStore } from '@/stores/notification-store'

import { useNotifications } from '../use-notifications'

const client = new QueryClient()

afterEach(() => {
  cleanup()
  client.clear()
  useNotificationStore.setState(useNotificationStore.getInitialState(), true)
  useNotificationStore.persist.clearStorage()
})

it('updates the unread badge immediately on single and bulk reads with a read notice', () => {
  client.setQueryData(['notice'], { success: true, data: 'Maintenance' })
  client.setQueryData(STATUS_QUERY_KEY, {
    announcements_enabled: true,
    announcements: [8, 7, 6, 5, 4].map((id) => ({ id })),
  })
  useNotificationStore.setState({
    lastReadNotice: 'Maintenance',
    readAnnouncementKeys: ['id:6', 'id:5', 'id:4'],
  })
  const { result } = renderHook(useNotifications, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })

  act(() => result.current.onOpenChange(true))
  expect(result.current.unreadKeys).toEqual(new Set(['id:8', 'id:7']))

  act(() => result.current.onRead('id:8'))
  expect(result.current.unreadKeys).toEqual(new Set(['id:7']))

  act(() => result.current.onMarkAllRead())
  expect(result.current.unreadKeys.size).toBe(0)
})
