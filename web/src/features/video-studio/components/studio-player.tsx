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
  ArrowDownToLine,
  Sparkles,
  Undo2,
  CloudUpload,
  Clapperboard,
  CodeXml,
  Maximize,
  MonitorPlay,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CardTitle } from '@/components/ui/card'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'

import type { useVideoPreview } from '../hooks/use-video-preview'
import { VIDEO_SANDBOX_DOCUMENT } from '../lib/sandbox'
import { DEFAULT_VIDEO_SPEC, sceneFilename, type AnimationWork } from '../types'
import { AnimationSettings } from './animation-settings'
import { DownloadSettings } from './download-settings'
import { ProjectCode } from './project-code'
import { PublicationStatus } from './visibility-action'

function timecode(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const remainder = Math.floor(seconds % 60)
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
}

const controlClass =
  'text-white hover:bg-white/15 hover:text-white dark:hover:bg-white/15'
const sliderClass =
  'cursor-pointer [&>div]:h-7 [&_[data-slot=slider-track]]:bg-white/25 [&_[data-slot=slider-thumb]]:border-white'

export function StudioPlayer({
  userId,
  player,
  work,
  onRepairScene,
  onReviewScene,
  reviewModel,
  reviewGroup,
  onUndo,
  mode = 'studio',
}: {
  userId: number
  work: AnimationWork | null
  player: ReturnType<typeof useVideoPreview>
  onRepairScene?: () => void
  onReviewScene?: (index: number) => void
  reviewModel?: string
  reviewGroup?: string
  onUndo?: () => void
  mode?: 'studio' | 'gallery' | 'cover'
}) {
  const { t } = useTranslation()
  const program = work?.program
  const wrapper = useRef<HTMLDivElement>(null)
  const resumeAfterSeek = useRef<boolean | null>(null)
  const { videoRef, videoUrl, playing, listening, preview, onTimeRef } = player
  const [reviewIndex, setReviewIndex] = useState<number | null>(null)
  const [showCode, setShowCode] = useState(false)
  const [position, setPosition] = useState(0)
  const [scrubTime, setScrubTime] = useState<number | null>(null)
  const [volume, setVolume] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    if (playing || player.isRendering) setShowCode(false)
  }, [playing, player.isRendering])

  const positionId = useId()
  const volumeId = useId()
  const spec = player.animationSpec ?? DEFAULT_VIDEO_SPEC
  const duration = spec.durationSeconds
  const disabled = player.isRendering || (!videoUrl && !player.isPreviewReady)
  const canRetry = !videoUrl && player.previewFailed
  const playLabel = playing ? t('Pause') : t('Play')
  const audioLabel = listening ? t('Mute preview') : t('Listen')
  const screenLabel = fullscreen ? t('Exit fullscreen') : t('Fullscreen')

  useEffect(() => {
    onTimeRef.current = setPosition
    return () => {
      onTimeRef.current = null
    }
  }, [onTimeRef])

  useEffect(() => {
    const syncFullscreen = () =>
      setFullscreen(document.fullscreenElement === wrapper.current)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) {
        setFullscreen(false)
      }
    }
    document.addEventListener('fullscreenchange', syncFullscreen)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen)
      document.removeEventListener('keydown', escape)
    }
  }, [])

  const toggleFullscreen = async () => {
    if (document.fullscreenElement === wrapper.current) {
      await document.exitFullscreen()
    } else if (!fullscreen && document.fullscreenEnabled && wrapper.current) {
      try {
        await wrapper.current.requestFullscreen()
      } catch {
        setFullscreen(true)
      }
    } else {
      setFullscreen(!fullscreen)
    }
  }

  const updateVideoTime = () => {
    const video = videoRef.current
    if (!video) return
    setPosition(video.ended ? duration : Math.min(duration, video.currentTime))
    player.syncVideoScene(video.currentTime)
  }

  const publishButton = (
    <Button
      size='sm'
      type='button'
      variant='outline'
      className='ml-auto'
      disabled={disabled}
      onClick={() => {
        setShowCode(false)
        preview(undefined, player.listening, false)
        player.requestPublish()
      }}
    >
      <CloudUpload aria-hidden />
      {t('Publish to gallery')}
    </Button>
  )

  const togglePlayback = () =>
    preview(videoRef.current?.ended ? 0 : undefined, listening, !playing)

  return (
    <div
      role='group'
      aria-label={t('Video player')}
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col gap-2',
        mode === 'studio' ? 'min-h-52 lg:min-h-0' : 'h-full'
      )}
    >
      {mode !== 'cover' && (
        <div className='flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2'>
          {mode === 'studio' && (
            <div className='flex min-w-0 items-center gap-2'>
              <CardTitle className='flex items-center gap-2'>
                <Clapperboard aria-hidden className='text-primary size-4' />
                {videoUrl ? t('Generated video') : t('Preview')}
              </CardTitle>
              {program ? (
                <span className='text-muted-foreground text-xs tabular-nums max-sm:hidden'>
                  {t(
                    '{{duration}} sec · {{width}} × {{height}} · {{fps}} fps',
                    {
                      duration,
                      width: spec.width,
                      height: spec.height,
                      fps: spec.fps,
                    }
                  )}
                </span>
              ) : (
                <span className='text-muted-foreground text-xs'>
                  ECLIPSE · {t('{{duration}} sec', { duration })}
                </span>
              )}
            </div>
          )}
          {program || mode === 'gallery' ? (
            <div className='ml-auto flex max-w-full flex-wrap items-center justify-end gap-2'>
              {player.isRendering ? (
                <>
                  <span className='text-muted-foreground text-xs tabular-nums'>
                    {t('Rendering video locally…')} {player.renderProgress}%
                  </span>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={player.resetPreview}
                  >
                    {t('Cancel')}
                  </Button>
                </>
              ) : (
                <>
                  {program && (
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      aria-pressed={showCode}
                      onClick={() => {
                        if (playing) preview(undefined, listening, false)
                        setShowCode(!showCode)
                      }}
                    >
                      {showCode ? (
                        <MonitorPlay aria-hidden />
                      ) : (
                        <CodeXml aria-hidden />
                      )}
                      {showCode
                        ? t('Back to preview')
                        : t('Show generated code')}
                    </Button>
                  )}
                  {player.sourceSpec && (
                    <DownloadSettings
                      player={player}
                      spec={player.sourceSpec}
                    />
                  )}
                  <Button
                    type='button'
                    className='gap-1.5 px-3'
                    disabled={disabled}
                    onClick={() => {
                      setShowCode(false)
                      void player.exportVideo()
                    }}
                  >
                    <ArrowDownToLine aria-hidden />
                    {player.missingAudio
                      ? t('Download without audio')
                      : t('Download')}
                  </Button>
                </>
              )}
            </div>
          ) : (
            <Badge variant='secondary'>{t('Sample animation preview')}</Badge>
          )}
        </div>
      )}
      {mode !== 'studio' && !canRetry && player.errorMessage && (
        <p role='alert' className='px-2 text-sm'>
          {player.errorMessage}
        </p>
      )}
      {mode === 'studio' && work ? (
        <div className='flex shrink-0 flex-wrap items-center gap-1.5'>
          <AnimationSettings work={work} compact />
          {onUndo && (
            <Button
              type='button'
              size='icon-sm'
              variant='ghost'
              aria-label={t('Undo changes')}
              title={t('Undo changes')}
              disabled={player.isRendering}
              onClick={onUndo}
            >
              <Undo2 aria-hidden />
            </Button>
          )}
          {onReviewScene && (
            <>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                disabled={disabled}
                onClick={() => {
                  preview(undefined, listening, false)
                  setReviewIndex(
                    Math.max(
                      0,
                      spec.scenes?.findIndex(
                        (scene) => scene.start === player.activeScene
                      ) ?? 0
                    )
                  )
                }}
              >
                <Sparkles aria-hidden />
                {t('Optimize scene')}
              </Button>
              <ConfirmDialog
                open={reviewIndex !== null}
                onOpenChange={(open) => {
                  if (!open) setReviewIndex(null)
                }}
                title={t('Optimize scene')}
                desc={t(
                  'Send up to 3 keyframes per round, the prompt and code to the selected model. Requires image input. Up to 2 billed requests. You can undo the result.'
                )}
                handleConfirm={() => {
                  if (reviewIndex !== null) onReviewScene(reviewIndex)
                  setReviewIndex(null)
                }}
              >
                <p className='text-muted-foreground text-sm wrap-anywhere'>
                  {[
                    spec.scenes?.[reviewIndex ?? 0]?.title,
                    reviewGroup,
                    reviewModel,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </ConfirmDialog>
            </>
          )}
          {work.publicationId ? (
            <PublicationStatus userId={userId} id={work.publicationId}>
              {publishButton}
            </PublicationStatus>
          ) : (
            publishButton
          )}
        </div>
      ) : null}
      <div className='[container-type:size] relative flex min-h-0 flex-1 flex-col'>
        {mode === 'studio' && showCode && program ? (
          <ProjectCode
            program={program}
            initialPath={
              player.failedScene
                ? sceneFilename(player.failedScene.index)
                : undefined
            }
          />
        ) : null}
        <div
          ref={wrapper}
          // Fit wide videos above the single-row controls without cropping the frame.
          style={
            mode === 'studio' && !fullscreen && spec.width > spec.height
              ? {
                  maxWidth: `max(32rem, (100cqh - 3rem - 1px) * ${spec.width / spec.height})`,
                }
              : undefined
          }
          className={cn(
            showCode && 'invisible',
            '@container/player flex min-w-0 flex-col overflow-hidden bg-slate-950 text-white',
            fullscreen
              ? 'fixed inset-0 z-50 h-dvh w-full'
              : 'mx-auto min-h-0 w-full flex-1 rounded-xl'
          )}
        >
          <div
            className={cn(
              'relative min-h-0 w-full flex-1 overflow-hidden',
              fullscreen ? 'bg-black' : 'bg-radial from-slate-700 to-slate-950'
            )}
          >
            {videoUrl ? (
              <video
                ref={videoRef}
                aria-label={t('Generated video')}
                className='absolute inset-0 size-full object-contain'
                onTimeUpdate={updateVideoTime}
                onSeeked={updateVideoTime}
                onPlay={() => player.setPlaying(true)}
                onPause={() => player.setPlaying(false)}
                onEnded={updateVideoTime}
                onLoadedMetadata={(e) =>
                  player.setListening(player.hasAudio && !e.currentTarget.muted)
                }
                onVolumeChange={(e) =>
                  player.setListening(
                    !e.currentTarget.muted && e.currentTarget.volume > 0
                  )
                }
                onError={() =>
                  player.setErrorMessage(
                    t('Video rendering did not produce a usable file.')
                  )
                }
                playsInline
                src={videoUrl}
              />
            ) : (
              <iframe
                aria-label={t('Animated storyboard preview')}
                className='pointer-events-none absolute inset-0 size-full border-0'
                ref={player.canvasFrameRef}
                referrerPolicy='no-referrer'
                allow='autoplay'
                sandbox='allow-scripts'
                srcDoc={VIDEO_SANDBOX_DOCUMENT}
                tabIndex={-1}
                title={t('Animated storyboard preview')}
              />
            )}
            {!videoUrl && !player.isPreviewReady && !canRetry ? (
              <div
                role='status'
                className='absolute inset-0 grid place-items-center bg-slate-950 bg-radial from-blue-500/20 to-transparent'
              >
                <LoadingState
                  inline
                  className='gap-3 text-sky-300 motion-reduce:[&_svg]:animate-none [&>span]:text-slate-100'
                  message={t('Generating preview…')}
                />
              </div>
            ) : null}
            {canRetry ? (
              <div className='absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto bg-slate-950/90 p-4 text-center text-sm'>
                <p
                  role='alert'
                  className='max-w-md leading-relaxed wrap-anywhere'
                >
                  {player.errorMessage}
                </p>
                <p className='max-w-md text-xs text-slate-300'>
                  {t(
                    'Retry runs the same code locally without calling the model.'
                  )}
                </p>
                <div className='flex flex-wrap justify-center gap-2'>
                  <Button
                    type='button'
                    variant='secondary'
                    onClick={player.resetPreview}
                  >
                    <RotateCcw aria-hidden />
                    {t('Retry')}
                  </Button>
                  {onRepairScene && (
                    <Button type='button' onClick={onRepairScene}>
                      {t('Repair scene (1 model request)')}
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
            {!disabled ? (
              <Button
                type='button'
                variant='ghost'
                aria-label={t('Toggle playback')}
                tabIndex={-1}
                className='absolute inset-0 size-full cursor-pointer rounded-none hover:bg-transparent hover:text-white dark:hover:bg-transparent'
                onClick={togglePlayback}
              >
                {!playing && position === 0 && scrubTime === null ? (
                  <span className='grid size-14 place-items-center rounded-full border border-white/30 bg-black/50 text-white shadow-lg backdrop-blur-md'>
                    <Play aria-hidden className='size-6 fill-current' />
                  </span>
                ) : null}
              </Button>
            ) : null}
          </div>
          <div className='flex shrink-0 flex-wrap items-center gap-x-1 border-t border-white/10 bg-slate-950 px-2 pb-2 @lg/player:flex-nowrap @lg/player:py-2'>
            <Button
              type='button'
              variant='ghost'
              size='icon'
              className={controlClass}
              aria-label={playLabel}
              title={playLabel}
              disabled={disabled}
              onClick={togglePlayback}
            >
              {playing ? (
                <Pause aria-hidden className='fill-current' />
              ) : (
                <Play aria-hidden className='fill-current' />
              )}
            </Button>
            <Button
              type='button'
              variant='ghost'
              size='icon'
              className={controlClass}
              aria-label={t('Replay')}
              title={t('Replay')}
              disabled={disabled}
              onClick={() => preview(0, listening)}
            >
              <RotateCcw aria-hidden />
            </Button>
            <div
              dir='ltr'
              className='mx-1 flex items-center gap-1.5 text-xs font-medium tabular-nums'
            >
              <span>{timecode(scrubTime ?? position)}</span>
              <span className='text-slate-500'>/</span>
              <span className='text-slate-300'>{timecode(duration)}</span>
            </div>
            <span className='sr-only' id={positionId}>
              {t('Playback position')}
            </span>
            <Slider
              aria-labelledby={positionId}
              thumbAlignment='center'
              className={cn(
                sliderClass,
                'order-first mx-2 min-w-0 basis-full @lg/player:order-none @lg/player:mx-2 @lg/player:flex-1'
              )}
              min={0}
              max={duration}
              step={0.01}
              largeStep={1}
              value={[scrubTime ?? position]}
              disabled={disabled}
              onValueChange={(value) => {
                resumeAfterSeek.current ??= playing
                const time = typeof value === 'number' ? value : value[0]
                setScrubTime(time)
                preview(time, listening, false)
              }}
              onValueCommitted={(value) => {
                setScrubTime(null)
                const resume = resumeAfterSeek.current
                resumeAfterSeek.current = null
                if (resume) {
                  preview(
                    typeof value === 'number' ? value : value[0],
                    listening,
                    true
                  )
                }
              }}
            />
            {player.hasAudio ? (
              <div className='ml-auto flex shrink-0 items-center gap-1'>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className={controlClass}
                  aria-label={audioLabel}
                  title={audioLabel}
                  disabled={disabled}
                  onClick={() => preview(undefined, !listening, playing)}
                >
                  {listening ? (
                    <Volume2 aria-hidden />
                  ) : (
                    <VolumeX aria-hidden />
                  )}
                </Button>
                <span className='sr-only' id={volumeId}>
                  {t('Volume')}
                </span>
                <Slider
                  aria-labelledby={volumeId}
                  thumbAlignment='center'
                  className={cn(
                    sliderClass,
                    'mx-2 hidden min-w-14 max-w-14 @xs/player:block [&_[data-slot=slider-range]]:bg-white'
                  )}
                  value={[listening ? Math.round(volume * 100) : 0]}
                  disabled={disabled}
                  onValueChange={(value) => {
                    const level =
                      (typeof value === 'number' ? value : value[0]) / 100
                    if (level === 0) {
                      preview(undefined, false, playing)
                      return
                    }
                    setVolume(level)
                    player.changeVolume(level)
                  }}
                />
              </div>
            ) : null}
            <Button
              type='button'
              variant='ghost'
              size='icon'
              className={cn(controlClass, !player.hasAudio && 'ml-auto')}
              aria-label={screenLabel}
              title={screenLabel}
              onClick={toggleFullscreen}
            >
              {fullscreen ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
