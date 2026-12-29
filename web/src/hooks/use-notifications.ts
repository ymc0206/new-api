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
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, useMemo } from 'react'

import type { AnnouncementItem } from '@/features/dashboard/types'
import {
  getAnnouncementKey,
  SITE_NOTICE_KEY,
  compareAnnouncements,
} from '@/lib/announcements'
import { getNotice } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { statusQueryOptions } from '@/lib/status-query'
import { useNotificationStore } from '@/stores/notification-store'

/**
 * Hook to manage notifications (Notice + Announcements)
 * Provides unread counts and read status management
 */
export function useNotifications() {
  const [open, setOpen] = useState(false)
  const [initialKey, setInitialKey] = useState<string>()
  // Fetch Notice from API
  const { data: noticeResponse, isLoading: noticeLoading } = useQuery({
    queryKey: ['notice'],
    queryFn: async () => requireServerSuccess(await getNotice()),
    staleTime: 1000 * 60 * 5, // 5 minutes
  })

  // Wait for the shared query instead of popping up a stale localStorage snapshot.
  const { data: status, isLoading: statusLoading } =
    useQuery(statusQueryOptions)
  const announcementsEnabled = status?.announcements_enabled ?? false
  const announcements = useMemo<AnnouncementItem[]>(() => {
    if (!announcementsEnabled || !Array.isArray(status?.announcements)) {
      return []
    }
    return status.announcements
  }, [announcementsEnabled, status?.announcements])

  // Notification store
  const {
    lastReadNotice,
    readAnnouncementKeys,
    markNoticeRead,
    markAnnouncementsRead,
    dismissedPopups,
    dismissPopups,
    closedUntilDate,
    setClosedUntilDate,
  } = useNotificationStore()

  // Extract notice content
  const noticeContent = noticeResponse?.success
    ? (noticeResponse.data || '').trim()
    : ''

  const { unreadKeys, popups } = useMemo(() => {
    const readKeys = new Set(readAnnouncementKeys)
    const unreadKeys = new Set<string>()
    const popups: { key: string; identity: string }[] = []
    if (noticeContent && noticeContent !== lastReadNotice) {
      unreadKeys.add(SITE_NOTICE_KEY)
      popups.push({ key: SITE_NOTICE_KEY, identity: `notice:${noticeContent}` })
    }
    for (const item of [...announcements].sort(compareAnnouncements)) {
      const key = getAnnouncementKey(item)
      if (readKeys.has(key)) continue
      unreadKeys.add(key)
      if (item.autoPopup === true) popups.push({ key, identity: key })
    }
    return { unreadKeys, popups }
  }, [noticeContent, lastReadNotice, announcements, readAnnouncementKeys])

  const loading = noticeLoading || statusLoading
  const muted = closedUntilDate === new Date().toDateString()
  const target = popups.find((item) => !dismissedPopups.includes(item.identity))
  useEffect(() => {
    if (open || loading || muted || !target) return
    setInitialKey(target.key)
    setOpen(true)
  }, [open, loading, muted, target])

  useEffect(() => {
    if (!muted) return
    const midnight = new Date().setHours(24, 0, 0, 0)
    const timer = window.setTimeout(
      () => setClosedUntilDate(null),
      midnight - Date.now()
    )
    return () => window.clearTimeout(timer)
  }, [muted, setClosedUntilDate])

  const onRead = (key: string) => {
    if (!unreadKeys.has(key)) return
    if (key === SITE_NOTICE_KEY) {
      markNoticeRead(noticeContent)
      return
    }
    markAnnouncementsRead([key])
  }

  const onMarkAllRead = () => {
    if (noticeContent) markNoticeRead(noticeContent)
    markAnnouncementsRead(announcements.map(getAnnouncementKey))
  }

  const onOpenChange = (next: boolean) => {
    if (next) {
      setInitialKey(undefined)
    } else {
      dismissPopups(popups.map((item) => item.identity))
    }
    setOpen(next)
  }

  const onCloseForToday = () => {
    setClosedUntilDate(new Date().toDateString())
    setOpen(false)
  }

  return {
    open,
    onOpenChange,
    notice: noticeContent,
    announcements,
    loading,
    unreadKeys,
    initialKey,
    muted,
    onRead,
    onMarkAllRead,
    onCloseForToday,
  }
}
