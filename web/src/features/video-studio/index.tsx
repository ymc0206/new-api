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
import {
  Clapperboard,
  GalleryHorizontalEnd,
  ListChecks,
  ChevronDown,
  LoaderCircle,
  MonitorPlay,
  WandSparkles,
  PencilLine,
  RotateCcw,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { ModelGroupSelector } from '@/components/model-group-selector'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@/components/ui/collapsible'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { getUserGroups, getUserModels } from '../playground/api'
import {
  ProtocolSelect,
  ReasoningSelect,
} from './components/animation-settings'
import { GenerationProgress } from './components/generation-progress'
import { PublishDialog } from './components/publish-dialog'
import { StudioGuide } from './components/studio-guide'
import { StudioPlayer } from './components/studio-player'
import { StudioStoryboard } from './components/studio-storyboard'
import {
  ADAPTIVE_THINKING_REQUIRED,
  animationProtocolForModel,
  useAnimationGeneration,
} from './hooks/use-animation-generation'
import { useVideoPreview } from './hooks/use-video-preview'
import { animationOutputLimit } from './lib/file-recovery'
import { DEFAULT_VIDEO_SPEC } from './types'

export function VideoStudio({
  userId,
  autoGuide,
  onShowWorks,
  onReview,
}: {
  userId: number
  autoGuide?: boolean
  onShowWorks: () => void
  onReview?: () => void
}) {
  const { t, i18n } = useTranslation()
  const stacked = useMediaQuery('(width < 64rem)')
  const { state, update, generate } = useAnimationGeneration(userId)
  const {
    selectedGroup,
    selectedModel,
    protocol,
    prompt,
    effort,
    work,
    revision,
    editorOpen,
    draft,
    received,
    cancelGeneration,
    failure,
    runningModel,
  } = state
  const isGenerating = cancelGeneration !== null
  const program = work?.program ?? null
  const editing = revision !== null && work !== null
  const instruction = editing ? revision : prompt
  const showFailure = !!failure && !work
  const player = useVideoPreview(program, isGenerating || showFailure)
  const {
    videoRef,
    sandboxKey,
    isRendering,
    videoUrl,
    errorMessage,
    setErrorMessage,
  } = player
  const scenes = isGenerating ? draft?.spec.scenes : player.scenes
  const busy = isGenerating || isRendering

  const groupsQuery = useQuery({
    queryKey: ['video-studio-groups', userId],
    queryFn: getUserGroups,
  })
  const groups = groupsQuery.data ?? []
  // Search in configured order only for the initial selection. Never move a
  // user who explicitly picked a group to another group's pricing.
  const candidates = groups.some((group) => group.value === selectedGroup)
    ? [selectedGroup]
    : groups.map((group) => group.value)
  const modelsQuery = useQuery({
    queryKey: ['video-studio-models', userId, candidates],
    enabled: candidates.length > 0,
    queryFn: async ({ signal }) => {
      for (const group of candidates) {
        signal.throwIfAborted()
        const available = await getUserModels(group)
        // The API supplies names without capabilities. Preserve custom aliases.
        const models = available.filter(
          ({ value }) =>
            !/(?:^|\/)(?:gpt-image|dall-e|sora|veo|imagen|whisper|tts|text-embedding)(?:[-.]|$)/i.test(
              value
            )
        )
        if (models.length) return { group, models }
      }
      return { group: candidates[0], models: [] }
    },
  })
  const effectiveGroup = modelsQuery.data?.group ?? candidates[0] ?? ''
  const models = modelsQuery.data?.models ?? []
  const effectiveModel = models.some((model) => model.value === selectedModel)
    ? selectedModel
    : (models[0]?.value ?? '')

  const automaticProtocol = animationProtocolForModel(effectiveModel)
  const effectiveProtocol = protocol === 'auto' ? automaticProtocol : protocol
  const previous = editing ? work : undefined
  const retry =
    failure &&
    failure.request.instruction === instruction.trim() &&
    failure.request.previous === previous &&
    failure.request.group === effectiveGroup &&
    failure.request.model === effectiveModel &&
    failure.request.protocol === effectiveProtocol &&
    (failure.request.reasoning_effort === effort || failure.outputLimit)
      ? failure
      : null
  const retryWithDefaults =
    !!retry &&
    retry.request.reasoning_effort === effort &&
    (retry.message === ADAPTIVE_THINKING_REQUIRED ||
      retry.checkpoint.useModelDefaults)
  const generationError = failure
    ? [
        showFailure && failure.message === 'Animation code generation failed.'
          ? ''
          : t(failure.message),
        failure.status,
        [failure.filename, failure.position].filter(Boolean).join(':'),
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const failureDetails = failure && (
    <span className='text-muted-foreground flex min-w-0 flex-col gap-1 text-xs tabular-nums'>
      <span>
        {t('Reasoning')} {formatNumber(received.reasoning, locale)}{' '}
        {t('characters')} · {t('Code')} {formatNumber(received.content, locale)}{' '}
        {t('characters')}
      </span>
      {retry?.retriesExhausted && (
        <span>
          {t(
            'Both automatic retries have been used. Completed files are kept in this tab. Retrying will incur additional charges.'
          )}
        </span>
      )}
      {failure.requestId && (
        <span className='inline-flex min-w-0 flex-wrap items-center gap-1'>
          {t('Request ID')}{' '}
          <span className='font-mono break-all'>{failure.requestId}</span>
          <CopyButton value={failure.requestId} className='size-6' />
        </span>
      )}
    </span>
  )

  const handleGenerate = (
    repairScene?: typeof player.failedScene,
    reviewIndex?: number
  ) => {
    if (
      (!repairScene && reviewIndex === undefined && !instruction.trim()) ||
      !effectiveModel ||
      !effectiveGroup ||
      isGenerating ||
      isRendering
    ) {
      return
    }

    if (videoRef.current && !videoRef.current.paused) videoRef.current.pause()
    setErrorMessage('')
    let checkpoint = retry?.checkpoint
    if (repairScene || reviewIndex !== undefined) checkpoint = undefined
    else if (checkpoint) {
      checkpoint = { ...checkpoint, useModelDefaults: retryWithDefaults }
    }
    void generate(
      {
        model: effectiveModel,
        protocol: effectiveProtocol,
        group: effectiveGroup,
        stream: true,
        max_tokens: animationOutputLimit(effectiveModel, effectiveProtocol),
        reasoning_effort: effort,
        instruction: repairScene
          ? 'Fix the failed scene without changing the other files.'
          : instruction.trim(),
        reviewIndex,
        previous:
          repairScene || reviewIndex !== undefined
            ? (work ?? undefined)
            : previous,
        repairScene,
      },
      checkpoint
    )
  }

  const handleSubmitExample = () => {
    update({
      prompt: t(
        'Create a 30-second sci-fi short titled ECLIPSE. Fly past a solar eclipse and a black hole, then through a light tunnel to an alien ocean. A crystal rises and bursts into a supernova. Sync the cuts to an original electronic score.'
      ),
    })
  }

  const loadingModels = groupsQuery.isLoading || modelsQuery.isLoading
  const canGenerate = Boolean(
    instruction.trim() && effectiveModel && effectiveGroup
  )
  let submitLabel = editing ? t('Apply changes') : t('Generate preview')
  if (retryWithDefaults) submitLabel = t('Retry with model defaults')
  else if (retry) {
    submitLabel = t('Retry from {{file}}', { file: retry.filename })
  }
  const missingAudio = player.missingAudio

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Code Animation')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <StudioGuide
          userId={userId}
          autoStart={!!autoGuide && !work && !failure && !instruction}
          disabled={busy}
          stacked={stacked}
          onStart={() => update({ editorOpen: true })}
        />
        {onReview && (
          <Button
            size='sm'
            variant='outline'
            disabled={isRendering}
            onClick={() => {
              if (player.playing) {
                player.preview(undefined, player.listening, false)
              }
              onReview()
            }}
          >
            <ListChecks aria-hidden />
            <span className='max-[360px]:sr-only'>
              {t('Manage animations')}
            </span>
          </Button>
        )}
        <Button
          id='studio-works'
          type='button'
          size='sm'
          variant='outline'
          disabled={isRendering}
          onClick={() => {
            if (player.playing) {
              player.preview(undefined, player.listening, false)
            }
            onShowWorks()
          }}
        >
          <GalleryHorizontalEnd aria-hidden />
          {t('My animations')}
        </Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        {work && player.publishOpen && player.videoBlob && videoUrl ? (
          <PublishDialog
            work={work}
            video={player.videoBlob}
            url={videoUrl}
            onClose={() => player.setPublishOpen(false)}
            onSubmitted={(id) => {
              update({ work: { ...work, publicationId: id } })
              player.setPublishOpen(false)
            }}
          />
        ) : null}
        <div className='mx-auto flex h-full w-full max-w-[96rem] flex-col gap-3 lg:max-h-[min(54rem,calc(100dvh-9rem))] lg:min-h-[min(34rem,calc(100dvh-9rem))]'>
          <p className='text-muted-foreground px-1 text-sm leading-relaxed max-lg:hidden'>
            {t(
              'Describe the motion and sound. Your text model writes the code, and your browser creates the video.'
            )}
          </p>
          <div
            aria-label={t('Animation workspace')}
            role='region'
            className='grid min-h-0 min-w-0 flex-1 grid-rows-[max-content_minmax(18rem,1fr)] items-stretch gap-3 lg:grid-cols-[minmax(20rem,0.72fr)_minmax(0,1.28fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-4 xl:grid-cols-[minmax(24rem,0.72fr)_minmax(0,1.28fr)] xl:gap-5'
          >
            <Collapsible
              open={!stacked || editorOpen}
              onOpenChange={(editorOpen) => update({ editorOpen })}
              render={
                <Card className='border-border/70 min-h-0 min-w-0 gap-2 shadow-xs max-lg:py-2.5 lg:gap-3 lg:overflow-hidden' />
              }
            >
              <CardHeader className='border-border/60 flex min-h-7 flex-row flex-wrap items-center justify-between gap-2 border-b pb-3'>
                <CardTitle className='flex items-center gap-2'>
                  <span className='bg-primary/10 text-primary grid size-8 place-items-center rounded-lg'>
                    <WandSparkles aria-hidden='true' className='size-4' />
                  </span>
                  {editing ? t('Revise animation') : t('Create animation')}
                </CardTitle>
                <div className='flex items-center gap-1'>
                  {program && !isGenerating ? (
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      disabled={busy}
                      onClick={() => {
                        update({
                          editorOpen: true,
                          revision: editing ? null : '',
                        })
                      }}
                    >
                      {editing ? (
                        <RotateCcw aria-hidden='true' />
                      ) : (
                        <PencilLine aria-hidden='true' />
                      )}
                      {editing ? t('Cancel') : t('Revise animation')}
                    </Button>
                  ) : null}
                  {stacked ? (
                    <CollapsibleTrigger
                      render={
                        <Button type='button' variant='ghost' size='icon-sm' />
                      }
                      aria-label={
                        editorOpen ? t('Collapse panel') : t('Expand panel')
                      }
                      disabled={busy}
                    >
                      <ChevronDown
                        className={editorOpen ? 'rotate-180' : ''}
                        aria-hidden
                      />
                    </CollapsibleTrigger>
                  ) : null}
                </div>
              </CardHeader>
              <CollapsibleContent
                render={
                  <CardContent className='flex min-h-0 flex-1 flex-col overflow-y-auto' />
                }
              >
                <form
                  className='min-h-full flex-1 gap-2 max-lg:grid max-lg:grid-cols-[minmax(0,1fr)] lg:flex lg:flex-col lg:gap-3'
                  onSubmit={(event) => {
                    event.preventDefault()
                    handleGenerate()
                  }}
                >
                  <div className='flex flex-1 flex-col gap-1 max-lg:col-span-full lg:gap-2'>
                    <label
                      className='text-sm font-medium max-lg:sr-only'
                      htmlFor='video-studio-prompt'
                    >
                      {editing
                        ? t('What should change?')
                        : t('What should the video show?')}
                    </label>
                    <Textarea
                      className='bg-muted/25 ring-border/50 focus-visible:ring-primary/40 field-sizing-fixed h-28 min-h-24 resize-y rounded-xl px-4 py-3 leading-relaxed ring-1 transition-colors lg:min-h-36 lg:flex-1 lg:resize-none'
                      id='video-studio-prompt'
                      disabled={busy}
                      onChange={(event) => {
                        const value = event.currentTarget.value
                        update(
                          editing ? { revision: value } : { prompt: value }
                        )
                      }}
                      placeholder={
                        editing
                          ? t('Describe the changes to this version…')
                          : t(
                              'Describe the subject, motion, music, sound effects or duration…'
                            )
                      }
                      rows={3}
                      value={instruction}
                    />
                    <div className='text-muted-foreground text-xs'>
                      {editing ? (
                        <span>
                          {t(
                            'The current code will be sent with your changes.'
                          )}
                        </span>
                      ) : (
                        <Button
                          disabled={busy}
                          variant='link'
                          size='xs'
                          className='px-0'
                          onClick={handleSubmitExample}
                          type='button'
                        >
                          {t('Try an example')}
                        </Button>
                      )}
                    </div>
                  </div>

                  <div
                    id='studio-model'
                    className='grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(6rem,30%)] gap-3 max-lg:col-span-full'
                  >
                    <div className='col-span-full flex min-w-0 flex-col gap-2'>
                      <span className='text-muted-foreground text-xs font-semibold tracking-wide uppercase'>
                        {t('Text model')}
                      </span>
                      <ModelGroupSelector
                        className='h-9 w-full max-w-none justify-between lg:h-10'
                        disabled={
                          groups.length === 0 || isGenerating || isRendering
                        }
                        groups={groups}
                        models={models}
                        onGroupChange={(selectedGroup) =>
                          update({ selectedGroup })
                        }
                        onModelChange={(selectedModel) =>
                          update({ selectedModel })
                        }
                        selectedGroup={effectiveGroup}
                        selectedModel={effectiveModel}
                      />
                    </div>
                    <ProtocolSelect
                      automatic={automaticProtocol}
                      value={protocol}
                      onChange={(protocol) => update({ protocol })}
                      disabled={busy}
                    />
                    <ReasoningSelect
                      value={effort}
                      onChange={(effort) => update({ effort })}
                      disabled={busy}
                    />
                  </div>
                  {groupsQuery.isError || modelsQuery.isError ? (
                    <p className='text-destructive text-xs' role='alert'>
                      {t(
                        'Could not load the available models. Refresh and try again.'
                      )}
                    </p>
                  ) : null}
                  {!loadingModels &&
                  models.length === 0 &&
                  !modelsQuery.isError ? (
                    <p className='text-muted-foreground text-xs'>
                      {t('No text models are available.')}
                    </p>
                  ) : null}
                  <div className='text-muted-foreground bg-muted/45 rounded-xl px-3 py-2.5 text-xs leading-relaxed max-lg:col-span-full max-lg:leading-4'>
                    <label className='text-foreground mb-1 flex cursor-pointer items-center gap-2'>
                      <Checkbox
                        checked={state.autoRecover}
                        disabled={busy}
                        onCheckedChange={(autoRecover) =>
                          update({ autoRecover })
                        }
                      />
                      {t(
                        'Auto-recover failed files, using lower reasoning when needed (up to 2 extra billed requests)'
                      )}
                    </label>
                    {t(
                      'Shared code, scenes and audio are billed separately. Videos render locally and are public only after approval.'
                    )}
                  </div>

                  <Button
                    id='studio-generate'
                    className='h-9 w-full gap-2 max-lg:col-span-full lg:h-10'
                    disabled={!canGenerate || isGenerating || isRendering}
                    type='submit'
                  >
                    {isGenerating ? (
                      <LoaderCircle
                        aria-hidden='true'
                        className='size-4 motion-safe:animate-spin'
                      />
                    ) : (
                      <MonitorPlay aria-hidden='true' className='size-4' />
                    )}
                    {isGenerating ? t('Generating preview…') : submitLabel}
                  </Button>
                </form>
              </CollapsibleContent>
            </Collapsible>

            <Card
              id={stacked ? undefined : 'studio-preview'}
              className='border-border/70 bg-card ring-primary/5 min-h-0 min-w-0 gap-2 overflow-auto pb-3 shadow-sm ring-1 max-lg:py-2.5'
            >
              <CardContent
                id={stacked ? 'studio-preview' : undefined}
                className='flex min-h-0 flex-1 flex-col gap-2'
              >
                {showFailure && (
                  <div
                    role='alert'
                    className='grid flex-1 place-content-center'
                  >
                    <ErrorState
                      className='min-h-0'
                      title={t('Animation code generation failed.')}
                      description={generationError}
                      action={failureDetails}
                    />
                  </div>
                )}
                {isGenerating ? (
                  <>
                    <div className='flex min-h-8 items-center gap-2'>
                      <CardTitle className='flex shrink-0 items-center gap-2'>
                        <Clapperboard
                          className='text-primary size-4'
                          aria-hidden
                        />
                        {t('Preview')}
                      </CardTitle>
                      <Badge
                        variant='secondary'
                        className='text-muted-foreground min-w-0 shrink'
                      >
                        <span className='truncate'>{runningModel}</span>
                      </Badge>
                      <Button
                        className='ml-auto'
                        type='button'
                        variant='outline'
                        size='sm'
                        onClick={cancelGeneration}
                      >
                        {t('Cancel')}
                      </Button>
                    </div>
                    <GenerationProgress
                      draft={draft}
                      pendingCode={state.pendingCode}
                      received={received}
                      waiting={state.waiting}
                      recovery={state.recovery}
                      prompt={instruction.trim()}
                    />
                  </>
                ) : (
                  !showFailure && (
                    <StudioPlayer
                      key={videoUrl ?? sandboxKey}
                      userId={userId}
                      player={player}
                      work={work}
                      reviewModel={effectiveModel}
                      reviewGroup={effectiveGroup}
                      onReviewScene={
                        work && !editing && effectiveModel && effectiveGroup
                          ? (index) => handleGenerate(undefined, index)
                          : undefined
                      }
                      onUndo={
                        state.undoWork && !editing
                          ? () =>
                              update({
                                work: state.undoWork,
                                undoWork: null,
                                failure: null,
                              })
                          : undefined
                      }
                      onRepairScene={
                        player.failedScene &&
                        work &&
                        !editing &&
                        work.group === effectiveGroup &&
                        work.model === effectiveModel &&
                        work.effort === effort
                          ? () => handleGenerate(player.failedScene)
                          : undefined
                      }
                    />
                  )
                )}
                {isGenerating && !draft ? (
                  <div aria-hidden className='flex shrink-0 gap-1.5 px-8 py-1'>
                    {Array.from({ length: 4 }, (_, index) => (
                      <Skeleton
                        key={index}
                        className='h-12 flex-1 rounded-lg motion-reduce:animate-none'
                      />
                    ))}
                  </div>
                ) : null}
                {!showFailure && scenes?.length ? (
                  <StudioStoryboard
                    scenes={scenes}
                    duration={
                      (isGenerating ? draft?.spec : program?.spec)
                        ?.durationSeconds ?? DEFAULT_VIDEO_SPEC.durationSeconds
                    }
                    current={
                      isGenerating ? draft?.scene?.start : player.activeScene
                    }
                    onSeek={
                      !busy && (player.isPreviewReady || videoUrl)
                        ? (time) => player.preview(time, player.listening)
                        : undefined
                    }
                  />
                ) : null}
                {isRendering ? (
                  <Progress
                    aria-label={t('Video creation progress')}
                    className='shrink-0 gap-0'
                    value={player.renderProgress}
                  />
                ) : null}
                {!busy && !videoUrl && missingAudio ? (
                  <p className='text-destructive text-xs' role='alert'>
                    {t(
                      'Sound is unavailable. Revise the soundtrack or download without audio.'
                    )}
                  </p>
                ) : null}
                {!busy && !videoUrl && player.audioError && !missingAudio ? (
                  <p className='text-destructive text-xs' role='alert'>
                    {t('Sound is unavailable.')}
                  </p>
                ) : null}
                {!showFailure &&
                (generationError || (errorMessage && !player.previewFailed)) ? (
                  <p className='text-destructive text-xs' role='alert'>
                    {generationError || errorMessage}
                    {failureDetails}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
