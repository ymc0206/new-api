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
import { ArrowLeft, Play } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import {
  publicationParams,
  usePublication,
  type CollectionScope,
} from '../hooks/use-publication'
import { useVideoPreview } from '../hooks/use-video-preview'
import { animationProgramFromProject } from '../lib/animation-project'
import type { AnimationProgram, SharedProject } from '../types'
import { AnimationSettings } from './animation-settings'
import { SourceFiles } from './project-code'
import { StudioPlayer } from './studio-player'
import { AnimationStatus, ReviewActions } from './visibility-action'

interface DetailProps {
  userId: number
  id: number
  scope: CollectionScope
  onClose: () => void
}

function GalleryPlayer(props: { program: AnimationProgram; userId: number }) {
  const player = useVideoPreview(props.program, false, 'gallery')
  return (
    <StudioPlayer
      key={player.videoUrl ?? player.sandboxKey}
      userId={props.userId}
      work={null}
      player={player}
      mode='gallery'
    />
  )
}

export function AnimationDetails(props: DetailProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState('video')
  const [runLocal, setRunLocal] = useState(false)
  const item = usePublication(props.userId, props.id, props.scope)
  const isLocal = item.data?.local_render === true
  const key = ['animation-gallery', props.userId, props.scope, props.id]
  const path = `/api/animation-gallery/${props.id}`
  const params = publicationParams(props.scope)
  const project = useQuery({
    enabled: item.isSuccess && ((isLocal && runLocal) || tab !== 'video'),
    queryKey: [...key, 'project'],
    queryFn: async ({ signal }) => {
      const response = await api.get(`${path}/project`, {
        params,
        signal,
        disableDuplicate: true,
      })
      return requireServerSuccess(response.data).data as SharedProject | null
    },
    gcTime: 0,
    retry: false,
    staleTime: Infinity,
  })
  const legacyVideo = useQuery({
    queryKey: [...key, 'video'],
    enabled: item.isSuccess && !isLocal && tab === 'video',
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await api.get<Blob>(`${path}/video`, {
        responseType: 'blob',
        params,
        signal,
        disableDuplicate: true,
      })
      return response.data
    },
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [legacyVideoUrl, setLegacyVideoUrl] = useState('')
  const [legacyVideoFailed, setLegacyVideoFailed] = useState(false)
  const [videoReady, setVideoReady] = useState(false)
  useEffect(() => {
    if (!legacyVideo.data) return
    const url = URL.createObjectURL(legacyVideo.data)
    setVideoReady(false)
    setLegacyVideoFailed(false)
    setLegacyVideoUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [legacyVideo.data])
  const program = useMemo(() => {
    if (!isLocal || !runLocal || !project.data) return null
    try {
      return animationProgramFromProject(project.data)
    } catch {
      return null
    }
  }, [isLocal, runLocal, project.data])

  const manage = props.scope !== 'gallery'
  const title = item.data?.title ?? t('Generated video')
  const playbackFailed =
    item.isError ||
    (isLocal
      ? runLocal && (project.isError || (project.isSuccess && !program))
      : legacyVideo.isError || legacyVideoFailed)
  const loadingVideo =
    item.isPending || (isLocal ? runLocal && project.isPending : !videoReady)
  const showOverlay = playbackFailed || loadingVideo || (isLocal && !runLocal)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={
        manage ? (
          <span className='line-clamp-2 wrap-anywhere' title={title}>
            {title}
          </span>
        ) : (
          title
        )
      }
      titleClassName={
        manage ? 'min-w-0 leading-snug font-semibold' : 'pr-8 wrap-anywhere'
      }
      headerClassName={
        manage ? '-mt-1 -ml-1 flex-row items-center pr-7 sm:-mt-3' : undefined
      }
      headerActions={
        manage && (
          <>
            <Button
              className='order-first'
              size='icon-sm'
              variant='ghost'
              aria-label={t('Back to list')}
              onClick={props.onClose}
            >
              <ArrowLeft aria-hidden />
            </Button>
            {item.data && <AnimationStatus item={item.data} />}
          </>
        )
      }
      footerClassName='flex-row flex-wrap justify-end py-3 sm:py-4'
      contentClassName='gap-3 sm:max-w-[min(60rem,94vw,max(36rem,calc(55dvh*16/9+3rem)))]'
      footer={
        props.scope === 'review' &&
        item.data?.review_status === 'pending' &&
        item.data.unpublished_at == null &&
        !item.isError && (
          <ReviewActions item={item.data} onReviewed={props.onClose} />
        )
      }
    >
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value)
          setVideoReady(false)
          setRunLocal(false)
        }}
        className='gap-3'
      >
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <TabsList>
            <TabsTrigger value='video'>{t('Video')}</TabsTrigger>
            <TabsTrigger value='code'>{t('Code')}</TabsTrigger>
            <TabsTrigger value='prompt'>{t('Animation prompt')}</TabsTrigger>
          </TabsList>
          {item.data && <AnimationSettings work={item.data} compact />}
        </div>
        <div className='relative'>
          <TabsContent
            value='video'
            className='data-[local=true]:text-foreground relative h-[min(55dvh,32rem)] overflow-hidden rounded-lg bg-slate-950 text-white data-[fit=true]:h-auto data-[local=true]:bg-transparent'
            data-local={isLocal && !showOverlay}
            data-fit={!isLocal && !!item.data?.cover}
          >
            {item.data?.cover && (!isLocal || showOverlay) && (
              <img
                alt=''
                className='aspect-[auto_16/9] max-h-[min(55dvh,32rem)] min-h-36 w-full object-contain data-[local=true]:absolute data-[local=true]:inset-0 data-[local=true]:h-full'
                data-local={isLocal}
                src={item.data.cover}
              />
            )}
            {tab === 'video' && program && runLocal && (
              <GalleryPlayer userId={props.userId} program={program} />
            )}
            {tab === 'video' &&
              !isLocal &&
              legacyVideoUrl &&
              !legacyVideoFailed && (
                <video
                  className='absolute inset-0 size-full object-contain'
                  controls
                  playsInline
                  autoPlay
                  muted
                  aria-label={item.data?.title ?? t('Generated video')}
                  poster={item.data?.cover}
                  src={legacyVideoUrl}
                  onLoadedData={() => setVideoReady(true)}
                  onError={() => setLegacyVideoFailed(true)}
                />
              )}
            {tab === 'video' && showOverlay && (
              <div className='absolute inset-0 grid place-items-center bg-slate-950/35 p-4 text-center text-white'>
                {playbackFailed ? (
                  <p
                    role='alert'
                    className='relative rounded-lg bg-black/65 px-4 py-2'
                  >
                    {t('Could not play the animation.')}
                  </p>
                ) : loadingVideo ? (
                  <div
                    role='status'
                    className='relative flex rounded-full bg-black/60 px-4 py-2.5 shadow-sm backdrop-blur-sm'
                  >
                    <LoadingState
                      inline
                      size='sm'
                      message={t('Loading...')}
                      className='motion-reduce:[&_svg]:animate-none [&>span]:text-white'
                    />
                  </div>
                ) : (
                  <Button
                    className='relative'
                    onClick={() => setRunLocal(true)}
                  >
                    <Play aria-hidden />
                    {t('Run code locally')}
                  </Button>
                )}
              </div>
            )}
          </TabsContent>
          {tab !== 'video' && (
            <TabsContent value={tab} className='relative h-[min(55dvh,32rem)]'>
              {(item.isPending || (item.isSuccess && project.isPending)) && (
                <LoadingState className='h-full min-h-0' />
              )}
              {(item.isError || project.isError) && (
                <p role='alert' className='grid h-full place-items-center'>
                  {t('Failed to load')}
                </p>
              )}
              {project.isSuccess && !project.data && (
                <EmptyState
                  className='h-full'
                  title={t(
                    'The author did not provide code or a prompt for this animation.'
                  )}
                />
              )}
              {project.data && tab === 'code' && (
                <SourceFiles sources={project.data.files} />
              )}
              {project.data && tab === 'prompt' && (
                <div className='bg-muted/25 flex h-full items-start gap-3 overflow-auto rounded-lg border p-4'>
                  <p className='flex-1 leading-relaxed wrap-anywhere whitespace-pre-wrap'>
                    {project.data.prompt}
                  </p>
                  <CopyButton
                    value={project.data.prompt}
                    tooltip={t('Copy prompt')}
                  />
                </div>
              )}
            </TabsContent>
          )}
        </div>
      </Tabs>
    </Dialog>
  )
}
