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
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ChevronLeft,
  ChevronRight,
  GalleryHorizontalEnd,
  ListChecks,
  Play,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { Item, ItemActions, ItemGroup, ItemMedia } from '@/components/ui/item'
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from '@/components/ui/pagination'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber, formatTimestampToDate } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  type CollectionScope,
  withPublicationTitle,
} from '../hooks/use-publication'
import { useVideoPreview } from '../hooks/use-video-preview'
import { animationProgramFromProject } from '../lib/animation-project'
import { VIDEO_SANDBOX_DOCUMENT } from '../lib/sandbox'
import type {
  AnimationProgram,
  PublishedAnimation,
  SharedProject,
} from '../types'
import { AnimationDetails } from './animation-details'
import { AnimationSettings } from './animation-settings'
import {
  AnimationAttribution,
  AnimationStatus,
  DeleteAnimationAction,
  VisibilityAction,
} from './visibility-action'

const PAGE_SIZE = 12

type CollectionProps = {
  userId: number
  page?: number
  work?: number
  review?: boolean
  status?: 'all' | 'hidden' | PublishedAnimation['review_status']
}

export function AnimationGallery(props: CollectionProps) {
  const { t } = useTranslation()
  return (
    <main
      aria-label={t('Animation gallery')}
      className='bg-muted/35 fixed inset-x-0 top-16 bottom-0 overflow-y-auto'
    >
      <div className='mx-auto w-full p-4 sm:p-6 md:px-8'>
        <AnimationCollection {...props} manage={false} />
      </div>
    </main>
  )
}

export function MyAnimations(props: CollectionProps) {
  return <AnimationCollection {...props} manage />
}

function AnimationCover({
  cover,
  compact,
  preview,
}: {
  cover: string
  compact?: boolean
  preview?: PublishedAnimation
}) {
  return (
    <div
      className={cn(
        'relative grid aspect-video shrink-0 place-items-center overflow-hidden bg-slate-950',
        compact ? 'w-24 rounded-lg @min-[32rem]:w-36' : 'w-full'
      )}
    >
      <img
        alt=''
        className='absolute inset-0 size-full scale-110 object-cover opacity-60 blur-xl'
        loading='lazy'
        src={cover}
      />
      <img
        alt=''
        className='absolute inset-0 size-full object-contain'
        loading='lazy'
        src={cover}
      />
      {preview ? (
        <HoverPreview item={preview} />
      ) : (
        <span
          className={cn(
            'grid place-items-center rounded-full border border-white/40 bg-black/40 text-white transition-transform motion-safe:group-hover:scale-110',
            compact
              ? 'relative size-7 @min-[32rem]:size-8'
              : 'absolute right-3 bottom-3 size-7 bg-black/55 shadow-sm backdrop-blur-sm'
          )}
        >
          <Play className='size-3.5 fill-current' aria-hidden />
        </span>
      )}
    </div>
  )
}

function GalleryHoverRenderer({ program }: { program: AnimationProgram }) {
  const { t } = useTranslation()
  const player = useVideoPreview(program, false, 'hover')
  return (
    <iframe
      aria-hidden='true'
      className={cn(
        'pointer-events-none absolute inset-0 size-full border-0',
        !player.isPreviewReady && 'opacity-0'
      )}
      ref={player.canvasFrameRef}
      referrerPolicy='no-referrer'
      sandbox='allow-scripts'
      srcDoc={VIDEO_SANDBOX_DOCUMENT}
      tabIndex={-1}
      title={t('Animated storyboard preview')}
    />
  )
}

function HoverPreview({ item }: { item: PublishedAnimation }) {
  const preview = useQuery({
    queryKey: ['animation-hover', item.id, item.local_render],
    staleTime: Infinity,
    retry: false,
    gcTime: 0,
    meta: { errorToast: false },
    queryFn: async ({ signal }) => {
      const path = `/api/animation-gallery/${item.id}`
      const config = {
        params: { mine: false, review: false },
        signal,
        disableDuplicate: true,
        skipErrorHandler: true,
      }
      if (item.local_render) {
        const response = await api.get(`${path}/project`, config)
        const project = requireServerSuccess(response.data)
          .data as SharedProject | null
        return project ? animationProgramFromProject(project) : null
      }
      const video = await api.get<Blob>(`${path}/video`, {
        ...config,
        params: { ...config.params, preview: true },
        responseType: 'blob',
      })
      return video.data
    },
  })
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!(preview.data instanceof Blob)) return
    const url = URL.createObjectURL(preview.data)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [preview.data])
  const previewProgram = preview.data instanceof Blob ? null : preview.data
  if (previewProgram) return <GalleryHoverRenderer program={previewProgram} />
  if (!previewUrl) return null
  return (
    <video
      aria-hidden='true'
      autoPlay
      className='absolute inset-0 size-full object-contain'
      loop
      muted
      playsInline
      src={previewUrl}
    />
  )
}

function PublicAnimationCard({
  item,
  page,
}: {
  item: PublishedAnimation
  page?: number
}) {
  const [activePreview, setActivePreview] = useState(false)
  const { t } = useTranslation()
  const created = formatTimestampToDate(item.created_at)
  return (
    <Card
      data-card-hover='false'
      onPointerEnter={(event) => {
        if (!item.local_render && event.pointerType === 'mouse') {
          setActivePreview(true)
        }
      }}
      onPointerLeave={() => setActivePreview(false)}
      className='group ring-border/80 hover:ring-primary/40 relative min-w-0 gap-0 rounded-lg py-0 shadow-xs transition-shadow hover:shadow-md'
    >
      <Link
        to='/animation-gallery'
        search={{ page, work: item.id }}
        onClick={() => setActivePreview(false)}
        aria-label={item.title}
        className='focus-visible:ring-ring absolute inset-0 z-10 rounded-lg focus-visible:ring-2 focus-visible:ring-inset'
      />
      {item.local_render && !activePreview && (
        <Button
          className='absolute top-3 right-3 z-20 shadow-md'
          size='sm'
          onClick={() => setActivePreview(true)}
        >
          <Play aria-hidden />
          {t('Run code locally')}
        </Button>
      )}
      <AnimationCover
        cover={item.cover}
        preview={activePreview ? item : undefined}
      />
      <CardHeader className='border-border/60 min-w-0 grid-cols-1 gap-2 rounded-none border-t px-3.5 py-3'>
        <div className='flex min-w-0 items-baseline justify-between gap-3'>
          <CardTitle
            title={item.title}
            className='min-w-0 truncate text-[15px] font-semibold'
          >
            {item.title}
          </CardTitle>
          <span
            className='text-muted-foreground shrink-0 text-xs tabular-nums'
            title={created}
          >
            {created.slice(0, 10)}
          </span>
        </div>
        <AnimationSettings work={item} compact highlightModel />
      </CardHeader>
    </Card>
  )
}

function AnimationCollection(props: CollectionProps & { manage: boolean }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const navigate = useNavigate()
  const page = props.page ?? 1
  const review = props.manage && Boolean(props.review)
  const mine = props.manage && !review
  const status = review ? (props.status ?? 'pending') : undefined
  const filters = {
    all: t('All'),
    pending: t('Pending review'),
    approved: t('Published'),
    hidden: t('Unpublished'),
    rejected: t('Rejected'),
  }
  const statuses = Object.keys(filters) as Array<keyof typeof filters>
  const to = props.manage ? '/video-studio' : '/animation-gallery'
  const listSearch = {
    works: mine || undefined,
    review: review || undefined,
    status: review ? props.status : undefined,
    page: props.page,
  }
  let scope: CollectionScope = 'gallery'
  if (mine) scope = 'mine'
  if (review) scope = 'review'
  const gallery = useQuery({
    queryKey: ['animation-gallery', props.userId, scope, 'list', status, page],
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await api.get('/api/animation-gallery', {
        params: { p: page, page_size: PAGE_SIZE, mine, review, status },
        signal,
        disableDuplicate: true,
      })
      return requireServerSuccess(response.data).data as {
        items: PublishedAnimation[]
        total: number
      }
    },
  })
  const items = (gallery.data?.items ?? []).map((item) =>
    withPublicationTitle(item, t('Untitled'))
  )
  const totalPages = Math.ceil((gallery.data?.total ?? 0) / PAGE_SIZE)
  useEffect(() => {
    if (
      !props.manage ||
      !gallery.isSuccess ||
      props.work ||
      page <= Math.max(1, totalPages)
    ) {
      return
    }
    void navigate({
      to: '/video-studio',
      search: {
        works: mine || undefined,
        review: review || undefined,
        status: review ? props.status : undefined,
        page: Math.max(1, totalPages),
      },
      replace: true,
    })
  }, [
    props.manage,
    props.work,
    props.status,
    gallery.isSuccess,
    mine,
    review,
    page,
    totalPages,
    navigate,
  ])
  const pagination =
    totalPages > 1 || page > 1 ? (
      <Pagination aria-label={t('Page')}>
        <PaginationContent className='gap-3'>
          <PaginationItem>
            <Button
              size={props.manage ? 'icon-sm' : 'sm'}
              variant='outline'
              aria-label={t('Previous page')}
              disabled={page === 1}
              onClick={() =>
                void navigate({ to, search: { ...listSearch, page: page - 1 } })
              }
            >
              {props.manage ? <ChevronLeft aria-hidden /> : t('Previous page')}
            </Button>
          </PaginationItem>
          <PaginationItem className='text-muted-foreground text-sm tabular-nums'>
            {formatNumber(page, locale)} /{' '}
            {formatNumber(Math.max(page, totalPages), locale)}
          </PaginationItem>
          <PaginationItem>
            <Button
              size={props.manage ? 'icon-sm' : 'sm'}
              variant='outline'
              aria-label={t('Next page')}
              disabled={page >= totalPages}
              onClick={() =>
                void navigate({ to, search: { ...listSearch, page: page + 1 } })
              }
            >
              {props.manage ? <ChevronRight aria-hidden /> : t('Next page')}
            </Button>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    ) : null
  const content = (
    <div
      key={page}
      className={cn(
        '@container flex min-w-0 flex-col gap-4',
        !props.manage && 'pb-2'
      )}
    >
      {props.work && (
        <AnimationDetails
          key={[props.userId, scope, props.work].join('-')}
          id={props.work}
          userId={props.userId}
          scope={scope}
          onClose={() =>
            void navigate({ to, search: listSearch, replace: true })
          }
        />
      )}
      {gallery.isPending ? <LoadingState /> : null}
      {gallery.isSuccess && !items.length ? (
        <EmptyState
          icon={review ? ListChecks : GalleryHorizontalEnd}
          title={
            status === 'pending'
              ? t('No animations pending review')
              : t('No animations yet')
          }
          description={
            mine
              ? t('Generate a preview, then choose Publish to gallery.')
              : undefined
          }
          className={cn(
            'bg-muted/20 rounded-xl border-dashed',
            props.manage ? 'min-h-48' : 'min-h-[calc(100dvh-8rem)]'
          )}
          bordered
        />
      ) : null}
      {props.manage && items.length > 0 && (
        <ItemGroup className='gap-0'>
          {items.map((item) => (
            <Item
              key={item.id}
              role='listitem'
              className='group hover:bg-muted/50 border-border/70 relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-none border-0 px-4 py-3 not-last:border-b @min-[32rem]:gap-x-4 @min-[32rem]:px-6 @min-[32rem]:py-4 @min-[36rem]:grid-cols-[auto_minmax(0,1fr)_auto]'
            >
              <Link
                to='/video-studio'
                search={{ ...listSearch, work: item.id }}
                aria-label={item.title}
                title={item.title}
                className='focus-visible:ring-ring absolute inset-0 z-10 focus-visible:ring-2 focus-visible:ring-inset'
              />
              <ItemMedia className='row-span-2 @min-[36rem]:row-span-3'>
                <AnimationCover cover={item.cover} compact />
              </ItemMedia>
              <div className='col-start-2 row-start-1 flex min-w-0 items-center gap-2 self-end'>
                <span className='truncate text-[15px] font-semibold'>
                  {item.title}
                </span>
                <AnimationStatus item={item} />
              </div>
              <div className='col-span-2 col-start-1 row-start-3 min-w-0 @min-[36rem]:col-span-1 @min-[36rem]:col-start-2 @min-[36rem]:row-start-2'>
                <AnimationSettings work={item} compact />
              </div>
              <div className='col-start-2 row-start-2 self-start @min-[36rem]:row-start-3'>
                <AnimationAttribution item={item} />
              </div>
              <ItemActions className='col-span-2 col-start-1 row-start-4 flex-wrap justify-end gap-2 @min-[36rem]:col-span-1 @min-[36rem]:col-start-3 @min-[36rem]:row-span-3 @min-[36rem]:row-start-1'>
                {((mine && item.mine && item.review_status !== 'rejected') ||
                  (review &&
                    item.review_status === 'approved' &&
                    item.unpublished_at == null)) && (
                  <VisibilityAction userId={props.userId} item={item} />
                )}
                {review &&
                  item.review_status === 'pending' &&
                  item.unpublished_at == null && (
                    <span
                      aria-hidden
                      className='flex h-8 items-center gap-1 text-xs font-medium text-sky-700 sm:text-sm dark:text-sky-300'
                    >
                      {t('View details')} <ChevronRight className='size-4' />
                    </span>
                  )}
                {(review || item.mine) && <DeleteAnimationAction item={item} />}
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      {!props.manage && (
        <div className='grid min-w-0 grid-cols-1 gap-x-4 gap-y-5 empty:hidden @min-[38rem]:grid-cols-2 @min-[58rem]:grid-cols-3 @min-[77rem]:grid-cols-4 @min-[97rem]:grid-cols-5 @min-[117rem]:grid-cols-6'>
          {items.map((item) => (
            <PublicAnimationCard
              key={[props.userId, item.id].join('-')}
              item={item}
              page={props.page}
            />
          ))}
        </div>
      )}
      {gallery.isError ? (
        <EmptyState
          title={t('Could not load the animation gallery.')}
          className='min-h-36'
          action={
            <Button variant='outline' onClick={() => void gallery.refetch()}>
              {t('Retry')}
            </Button>
          }
        />
      ) : null}
      {!props.manage && pagination}
    </div>
  )
  if (!props.manage) return content
  const Icon = review ? ListChecks : GalleryHorizontalEnd
  return (
    <Dialog
      open
      title={
        <>
          <Icon aria-hidden className='text-primary size-5' />
          {review ? t('Manage animations') : t('My animations')}
        </>
      }
      headerActions={
        gallery.isSuccess && (
          <Badge
            variant='secondary'
            className='text-muted-foreground tabular-nums'
          >
            {status && filters[status]}{' '}
            {formatNumber(gallery.data.total, locale)}
          </Badge>
        )
      }
      onOpenChange={(open) => {
        if (!open) {
          void navigate({ to: '/video-studio', search: {}, replace: true })
        }
      }}
      contentClassName={cn(
        'gap-0 overflow-hidden p-0 sm:max-w-3xl sm:p-0 [&_[data-slot=dialog-close]]:top-3 [&_[data-slot=dialog-close]]:right-3',
        props.work && 'opacity-0'
      )}
      headerClassName='flex-row flex-wrap items-center border-b py-4 pr-12 pl-4 sm:pl-6'
      titleClassName='flex items-center gap-2 font-semibold'
      bodyClassName={items.length || review ? 'py-0' : 'p-4 sm:px-6'}
      footer={pagination}
      footerClassName='mx-0 mb-0 py-3 sm:mx-0 sm:mb-0 sm:py-3'
    >
      {status && (
        <Tabs
          value={status}
          className='bg-background sticky top-0 z-30 overflow-x-auto border-b px-4 py-3 sm:px-6'
          onValueChange={(value) => {
            const next = statuses.find((key) => key === value)
            if (next) {
              void navigate({
                to: '/video-studio',
                search: { review: true, status: next },
              })
            }
          }}
        >
          <TabsList aria-label={t('Status')}>
            {statuses.map((value) => (
              <TabsTrigger key={value} value={value} className='px-3'>
                {filters[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {content}
    </Dialog>
  )
}
