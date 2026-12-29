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
import { AlertTriangle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  getIntelligenceResults,
  intelligenceResultsQueryKey,
} from './intelligence-api'
import { IntelligencePreviewScrollProvider } from './intelligence-preview'
import { IntelligenceResultCard } from './intelligence-result-card'
import { buildIntelligenceCards } from './intelligence-results'
import { MonitorGroupList, MonitorGroupTab } from './monitor-group-tab'
import { RefreshControl } from './refresh-control'

export function IntelligenceMonitor(props: {
  refreshContainer?: HTMLElement | null
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [activeGroupKey, setActiveGroupKey] = useState('all')
  const groupTabs = useRef<HTMLDivElement>(null)
  const resultsViewport = useRef<HTMLDivElement>(null)
  const focusGroup = useRef(false)
  const [scrolling, setScrolling] = useState(false)
  const scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const handleScroll = useCallback(() => {
    // Keep existing visible previews, but defer new documents and requests
    // until scrolling settles. Updating state only at either edge avoids a
    // render on every scroll event.
    setScrolling(true)
    clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => setScrolling(false), 180)
  }, [])
  useEffect(() => () => clearTimeout(scrollTimer.current), [])
  const query = useQuery({
    queryKey: intelligenceResultsQueryKey,
    queryFn: getIntelligenceResults,
    refetchInterval: (query) =>
      query.state.data?.history.some(
        (task) => task.status === 'pending' || task.status === 'running'
      )
        ? 3000
        : 30000,
    meta: { errorToast: false },
  })
  const { cards, overviewCards, groupCounts } = useMemo(
    () =>
      buildIntelligenceCards(
        query.data?.history ?? [],
        query.data?.group_order
      ),
    [query.data?.history, query.data?.group_order]
  )
  const groupOptions = useMemo(
    () =>
      [...groupCounts].map(([group, count]) => ({
        key: JSON.stringify(group),
        label: group || t('Ungrouped'),
        count,
      })),
    [groupCounts, t]
  )
  const selectedGroupKey = groupOptions.some(
    (group) => group.key === activeGroupKey
  )
    ? activeGroupKey
    : 'all'
  const filteredCards = useMemo(() => {
    if (selectedGroupKey === 'all') return overviewCards
    return cards.filter(
      (card) => JSON.stringify(card.group) === selectedGroupKey
    )
  }, [cards, overviewCards, selectedGroupKey])
  const handleGroupSelect = useCallback((group: string) => {
    focusGroup.current = true
    setActiveGroupKey(JSON.stringify(group))
  }, [])
  useEffect(() => {
    const selected = groupTabs.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    )
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (focusGroup.current) {
      selected?.focus({ preventScroll: true })
      focusGroup.current = false
    }
  }, [selectedGroupKey])
  useEffect(() => {
    if (resultsViewport.current) resultsViewport.current.scrollTop = 0
  }, [selectedGroupKey])

  if (query.isPending) return <LoadingState />
  if (!query.data) return <ErrorState onRetry={() => void query.refetch()} />
  const refreshControl = (
    <RefreshControl
      loading={false}
      refreshing={query.isFetching}
      lastUpdated={new Date(query.dataUpdatedAt)}
      onRefresh={() => void query.refetch()}
      autoRefresh={false}
    />
  )
  return (
    <section
      aria-label={t('Intelligence test history')}
      className='flex h-full min-h-0 min-w-0 flex-col'
    >
      <Tabs
        value={selectedGroupKey}
        onValueChange={(value) => {
          setActiveGroupKey(value || 'all')
        }}
        className='min-h-0 min-w-0 flex-1 gap-2'
      >
        <div className='flex shrink-0 flex-col gap-3'>
          <div className='flex min-w-0 flex-col gap-2 lg:flex-row lg:items-center'>
            {groupOptions.length > 0 && (
              <MonitorGroupList listRef={groupTabs}>
                {[
                  {
                    key: 'all',
                    label: t('All'),
                    count: overviewCards.length,
                  },
                  ...groupOptions,
                ].map((group) => (
                  <MonitorGroupTab
                    key={group.key}
                    value={group.key}
                    label={group.label}
                    count={formatNumber(group.count, locale)}
                    accessibleLabel={group.label}
                  />
                ))}
              </MonitorGroupList>
            )}
            {props.refreshContainer ? (
              createPortal(refreshControl, props.refreshContainer)
            ) : (
              <div className='shrink-0 lg:ml-auto'>{refreshControl}</div>
            )}
          </div>
          {query.isError && (
            <Alert variant='destructive'>
              <AlertTriangle aria-hidden='true' />
              <AlertDescription>
                {t('Refresh failed. Showing the last available data.')}
              </AlertDescription>
            </Alert>
          )}
        </div>
        <IntelligencePreviewScrollProvider scrolling={scrolling}>
          <TabsContent
            ref={resultsViewport}
            onScroll={handleScroll}
            value={selectedGroupKey}
            className='@container min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1 pt-1 pb-2'
          >
            {filteredCards.length === 0 && (
              <EmptyState
                title={t('No intelligence test results yet')}
                bordered
              />
            )}
            <div className='grid min-w-0 grid-cols-1 gap-4 @min-[36rem]:grid-cols-2 @min-[60rem]:grid-cols-3 @min-[80rem]:grid-cols-4'>
              {filteredCards.map((card) => (
                <IntelligenceResultCard
                  key={card.id}
                  {...card}
                  showGroup={selectedGroupKey === 'all'}
                  onGroupSelect={handleGroupSelect}
                />
              ))}
            </div>
          </TabsContent>
        </IntelligencePreviewScrollProvider>
      </Tabs>
    </section>
  )
}
