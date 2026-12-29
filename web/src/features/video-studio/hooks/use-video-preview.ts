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
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { animationLibraries } from '../lib/animation-libraries'
import { animationProject } from '../lib/animation-project'
import { SAMPLE_ANIMATION_CODE } from '../lib/eclipse'
import type { ProjectRequest } from '../lib/generate-project'
import {
  DEFAULT_VIDEO_SPEC,
  getVideoBitrate,
  MAX_VIDEO_BLOB_BYTES,
  sceneFilename,
  outputSpec,
  type Resolution,
  type AnimationProgram,
} from '../types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function downloadVideo(url: string, extension: string) {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `new-api-motion-${Date.now()}.${extension}`
  anchor.click()
}

export function useVideoPreview(
  program: AnimationProgram | null,
  isGenerating: boolean,
  mode: 'studio' | 'gallery' | 'hover' = 'studio'
) {
  const { t } = useTranslation()
  const canvasFrameRef = useRef<HTMLIFrameElement>(null)
  const exportAbortRef = useRef<AbortController | null>(null)
  const publishAfterRenderRef = useRef(false)
  const objectUrlRef = useRef<string | null>(null)
  const compileIdRef = useRef(0)
  const renderIdRef = useRef(0)
  const [hasAudio, setHasAudio] = useState(false)
  const [listening, setListening] = useState(false)
  const [playing, setPlaying] = useState(false)
  // Frequent clock ticks only need to update the player, not the editor.
  const onTimeRef = useRef<((seconds: number) => void) | null>(null)
  const [audioError, setAudioError] = useState(false)
  const [exportAudioFailed, setExportAudioFailed] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [resolution, setResolution] = useState<Resolution>('original')
  const [exportFps, setExportFps] = useState<number>()
  const animationSpec = program?.spec
  const previewSpec = useMemo(
    () => animationSpec && outputSpec(animationSpec, 'preview'),
    [animationSpec]
  )
  const downloadSpec =
    animationSpec && outputSpec(animationSpec, resolution, exportFps)
  const [activeScene, setActiveScene] = useState(0)
  const scenes = useMemo(
    () =>
      program
        ? program.spec.scenes
        : [
            { start: 0, title: t('Solar eclipse') },
            { start: 4, title: t('Photon ring') },
            { start: 8, title: t('Hyperspace') },
            { start: 12, title: t('Tidal sea') },
            { start: 16, title: t('Crystal gate') },
            { start: 20, title: t('Supernova') },
            { start: 26, title: t('Afterglow') },
          ],
    [program, t]
  )
  const [isRendering, setIsRendering] = useState(false)
  const [sandboxKey, setSandboxKey] = useState(0)
  const [isSandboxReady, setIsSandboxReady] = useState(false)
  const [isPreviewReady, setIsPreviewReady] = useState(false)
  const missingAudio =
    !!animationSpec?.audio && isPreviewReady && (!hasAudio || exportAudioFailed)
  const [renderProgress, setRenderProgress] = useState(0)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [videoBlob, setVideoBlob] = useState<Blob | null>(null)
  const [publishOpen, setPublishOpen] = useState(false)
  const [videoExtension, setVideoExtension] = useState('webm')
  const [errorMessage, setErrorMessage] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const [failedScene, setFailedScene] =
    useState<ProjectRequest['repairScene']>()

  const showVideo = (blob: Blob, audio: boolean) => {
    const url = URL.createObjectURL(blob)
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = url
    setIsSandboxReady(false)
    setIsPreviewReady(false)
    setHasAudio(audio)
    setPlaying(false)
    setListening(audio)
    setActiveScene(0)
    setVideoUrl(url)
    setVideoBlob(blob)
    const extension = blob.type.includes('mp4') ? 'mp4' : 'webm'
    setVideoExtension(extension)
    setRenderProgress(100)
    setErrorMessage('')
    setIsRendering(false)
    if (publishAfterRenderRef.current) {
      publishAfterRenderRef.current = false
      setPublishOpen(true)
    } else {
      downloadVideo(url, extension)
    }
  }

  useEffect(() => {
    if (isGenerating) {
      // The pending task replaces the iframe. Wait for its replacement to
      // signal readiness before compiling a new or restored project.
      setIsSandboxReady(false)
      setPreviewFailed(false)
      setFailedScene(undefined)
      setIsPreviewReady(false)
      setActiveScene(0)
      setPlaying(false)
      setListening(false)
      setAudioError(false)
      return
    }
    if (!isSandboxReady) return
    const compileId = ++compileIdRef.current
    setActiveScene(0)
    setPreviewFailed(false)
    setFailedScene(undefined)
    setErrorMessage('')
    setIsPreviewReady(false)
    setPlaying(false)
    onTimeRef.current?.(0)
    setHasAudio(false)
    setExportAudioFailed(false)
    setAudioError(false)
    setListening(false)
    const project = program && animationProject(program)
    const code = project?.worker ?? SAMPLE_ANIMATION_CODE
    const spec = previewSpec ?? { ...DEFAULT_VIDEO_SPEC, scenes }
    const checkTimes = new Set<number>()
    if (mode === 'studio' && program?.files) {
      const cuts = program.spec.scenes
      for (const [index, scene] of cuts.entries()) {
        const end = cuts[index + 1]?.start ?? spec.durationSeconds
        checkTimes.add(scene.start)
        checkTimes.add((scene.start + end) / 2)
        const last = (Math.ceil(end * spec.fps) - 1) / spec.fps
        if (last > scene.start && last < end) checkTimes.add(last)
      }
    }
    const frame = canvasFrameRef.current?.contentWindow
    let disposed = false
    const compile = (
      libraries?: Awaited<ReturnType<typeof animationLibraries>>
    ) => {
      if (disposed) return
      frame?.postMessage(
        {
          source: 'video-studio',
          type: 'compile',
          compileId,
          sample: !program,
          checkTimes: [...checkTimes].sort((a, b) => a - b),
          sceneLines: project?.sceneLines,
          code,
          libraries,
          spec: mode === 'hover' ? { ...spec, audio: false } : spec,
        },
        '*'
      )
    }
    const loading = animationLibraries(code)
    if (loading) {
      void loading.then(compile, () => {
        if (disposed) return
        setPreviewFailed(true)
        setErrorMessage(t('The animation code could not start.'))
      })
    } else compile()
    return () => {
      disposed = true
    }
  }, [program, scenes, isSandboxReady, isGenerating, mode, previewSpec, t])

  useLayoutEffect(() => {
    const handleSandboxMessage = (event: MessageEvent<unknown>) => {
      if (
        event.source !== canvasFrameRef.current?.contentWindow ||
        event.origin !== 'null' ||
        !isRecord(event.data) ||
        event.data.source !== 'video-studio-sandbox' ||
        typeof event.data.type !== 'string'
      ) {
        return
      }

      const message = event.data
      if (message.type === 'ready') {
        setIsSandboxReady(true)
        return
      }

      if (message.type === 'unsupported') {
        setPreviewFailed(true)
        setErrorMessage(
          t('This browser does not support the isolated animation preview.')
        )
        return
      }

      if (message.type === 'playback-time') {
        if (
          message.compileId === compileIdRef.current &&
          typeof message.time === 'number' &&
          Number.isFinite(message.time) &&
          message.time >= 0
        ) {
          onTimeRef.current?.(message.time)
        }
        return
      }

      if (message.type === 'scene-change') {
        if (
          message.compileId === compileIdRef.current &&
          typeof message.start === 'number' &&
          Number.isFinite(message.start)
        ) {
          setActiveScene(message.start)
        }
        return
      }

      if (message.type === 'preview-ready') {
        if (message.compileId !== compileIdRef.current) return
        setPlaying(true)
        setListening(false)
        setHasAudio(message.audio === true)
        setIsPreviewReady(true)
        return
      }

      if (message.type === 'listening' || message.type === 'audio-error') {
        if (message.compileId !== compileIdRef.current) return
        setAudioError(message.type === 'audio-error')
        setListening(message.audible === true)
        return
      }

      if (message.type === 'preview-error') {
        if (message.compileId !== compileIdRef.current) return
        setIsPreviewReady(false)
        setPlaying(false)
        setListening(false)
        setIsRendering(false)
        setPreviewFailed(true)
        let reason = t('The preview worker stopped. Retry to restart it.')
        switch (message.reason) {
          case 'frame-timeout':
            reason = t('The browser took too long to draw a frame.')
            break
          case 'frame-failed':
            reason = t('The animation code failed while drawing a frame.')
            break
          case 'compile-failed':
            reason = t('The animation code could not start.')
            break
          case 'invalid-video-spec':
            reason = t('The generated video specification is invalid.')
            break
          case 'graphics-unavailable':
            reason = t('The browser could not initialize the graphics context.')
            break
          case 'sandbox-unavailable':
            reason = t(
              'This browser does not support the isolated animation preview.'
            )
            break
        }
        const details = [reason]
        const errorType =
          message.errorType === 'TypeError' ||
          message.errorType === 'ReferenceError' ||
          message.errorType === 'RangeError'
            ? message.errorType
            : undefined
        if (errorType) details.push(errorType)
        const time = message.time
        if (
          typeof time === 'number' &&
          Number.isFinite(time) &&
          time >= 0 &&
          time <=
            (animationSpec?.durationSeconds ??
              DEFAULT_VIDEO_SPEC.durationSeconds)
        ) {
          let index = (scenes?.length ?? 0) - 1
          while (scenes && index >= 0 && scenes[index].start > time) index--
          const scene = scenes?.[index]
          if (scene) {
            setActiveScene(scene.start)
            const line = message.line
            const validLine =
              typeof line === 'number' &&
              Number.isInteger(line) &&
              line > 0 &&
              program?.files &&
              line <=
                program.files.scenes[index].split(/\r\n|[\r\n\u2028\u2029]/u)
                  .length
                ? line
                : undefined
            if (program?.files) {
              details.push(
                [sceneFilename(index), validLine].filter(Boolean).join(':')
              )
            }
            if (program?.files && message.reason === 'frame-failed') {
              onTimeRef.current?.(time)
              setFailedScene({
                line: validLine,
                index,
                time: Math.round(time * 100) / 100,
                errorType: errorType ?? 'Error',
              })
            }
            details.push(scene.title)
          }
          details.push(
            t('{{duration}} sec', { duration: Math.round(time * 100) / 100 })
          )
        }
        if (program?.files && Array.isArray(message.otherScenes)) {
          for (const index of message.otherScenes.slice(
            0,
            program.files.scenes.length
          )) {
            if (
              Number.isInteger(index) &&
              index >= 0 &&
              index < program.files.scenes.length
            ) {
              details.push(sceneFilename(index))
            }
          }
        }
        setErrorMessage(details.join(' · '))
        return
      }

      if (message.type === 'render-started') {
        if (message.renderId !== renderIdRef.current) return
        setIsRendering(true)
        return
      }

      if (message.type === 'render-progress') {
        if (message.renderId !== renderIdRef.current) return
        if (
          typeof message.progress === 'number' &&
          Number.isFinite(message.progress)
        ) {
          setRenderProgress(
            Math.max(0, Math.min(100, Math.floor(message.progress)))
          )
        }
        return
      }

      if (message.type === 'render-error') {
        if (message.renderId !== renderIdRef.current) return
        publishAfterRenderRef.current = false
        exportAbortRef.current?.abort()
        setIsRendering(false)
        if (message.reason === 'audio-unavailable') {
          setExportAudioFailed(true)
        } else if (message.reason === 'recording-unsupported') {
          setErrorMessage(t('This browser does not support video recording.'))
        } else if (message.reason === 'frame-timeout') {
          setErrorMessage(t('The browser took too long to draw a frame.'))
        } else if (message.reason === 'output-too-large') {
          setErrorMessage(
            t(
              'The rendered video exceeds the file size limit. Try a shorter duration or a smaller frame size.'
            )
          )
        } else {
          setErrorMessage(t('Video rendering failed. Please try again.'))
        }
        return
      }

      if (message.type === 'render-complete') {
        if (message.renderId !== renderIdRef.current || !renderIdRef.current) {
          return
        }
        ++renderIdRef.current
        setIsRendering(false)
        const blob = message.blob
        if (
          !(blob instanceof Blob) ||
          blob.size === 0 ||
          blob.size > MAX_VIDEO_BLOB_BYTES ||
          (!blob.type.startsWith('video/mp4') &&
            !blob.type.startsWith('video/webm'))
        ) {
          publishAfterRenderRef.current = false
          setErrorMessage(t('Video rendering did not produce a usable file.'))
          return
        }

        showVideo(blob, message.audio === true)
      }
    }

    window.addEventListener('message', handleSandboxMessage)
    return () => window.removeEventListener('message', handleSandboxMessage)
  }, [t, animationSpec, scenes, program])

  useEffect(
    () => () => {
      exportAbortRef.current?.abort()
      canvasFrameRef.current?.contentWindow?.postMessage(
        { source: 'video-studio', type: 'dispose' },
        '*'
      )
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    },
    []
  )

  const syncVideoScene = (time: number) => {
    if (!scenes?.length) return
    let start = 0
    for (const scene of scenes) {
      if (scene.start > time) break
      start = scene.start
    }
    setActiveScene(start)
  }

  const preview = (
    offset: number | undefined,
    audible: boolean,
    play = true
  ) => {
    if (isRendering || isGenerating || (!videoUrl && !isPreviewReady)) return
    if (offset !== undefined) {
      syncVideoScene(offset)
      onTimeRef.current?.(offset)
    }
    const video = videoRef.current
    if (video) {
      video.muted = !audible
      if (offset !== undefined) video.currentTime = offset
      if (!play) video.pause()
      else if (video.paused) {
        void video.play().catch(() => setPlaying(false))
      }
      return
    }
    setPlaying(play)
    setListening(audible)
    canvasFrameRef.current?.contentWindow?.postMessage(
      {
        source: 'video-studio',
        type: 'preview',
        compileId: compileIdRef.current,
        offset,
        audible,
        playing: play,
      },
      '*'
    )
  }

  const changeVolume = (volume: number) => {
    if (videoRef.current) {
      videoRef.current.volume = volume
    } else {
      canvasFrameRef.current?.contentWindow?.postMessage(
        {
          source: 'video-studio',
          type: 'volume',
          compileId: compileIdRef.current,
          volume,
        },
        '*'
      )
    }
    if (!listening) preview(undefined, true, playing)
  }

  const exportVideo = async (publish = false) => {
    if (isRendering || isGenerating) return
    if (videoUrl) {
      if (publish) setPublishOpen(true)
      else downloadVideo(videoUrl, videoExtension)
      return
    }
    const includeAudio = hasAudio && !exportAudioFailed
    if (
      !downloadSpec ||
      !isPreviewReady ||
      !canvasFrameRef.current?.contentWindow
    ) {
      setErrorMessage(t('Wait for the animation preview to finish loading.'))
      return
    }
    publishAfterRenderRef.current = publish
    const renderId = ++renderIdRef.current
    preview(undefined, false, false)
    setAudioError(false)
    setIsRendering(true)
    setRenderProgress(0)
    setErrorMessage('')
    const frame = canvasFrameRef.current.contentWindow
    const request = {
      source: 'video-studio',
      type: 'render',
      spec: downloadSpec,
      renderId,
      compileId: compileIdRef.current,
      audio: includeAudio,
      bitrate: getVideoBitrate(
        downloadSpec.width,
        downloadSpec.height,
        downloadSpec.fps,
        downloadSpec.durationSeconds
      ),
    }
    if (
      typeof VideoEncoder !== 'undefined' &&
      (!includeAudio || typeof AudioEncoder !== 'undefined')
    ) {
      const controller = new AbortController()
      exportAbortRef.current = controller
      try {
        const { encodeFrames } = await import('../lib/frame-export')
        const result = await encodeFrames({
          spec: downloadSpec,
          audio: includeAudio,
          signal: controller.signal,
          progress: (percent) => {
            if (!controller.signal.aborted) setRenderProgress(percent)
          },
          begin: (port) => frame.postMessage(request, '*', [port]),
        })
        if (controller.signal.aborted) return
        if (result) {
          showVideo(result, includeAudio)
          return
        }
      } catch (error) {
        if (controller.signal.aborted) return
        frame.postMessage(
          { source: 'video-studio', type: 'cancel-export', renderId },
          '*'
        )
        setIsRendering(false)
        setErrorMessage(
          error instanceof RangeError
            ? t(
                'The rendered video exceeds the file size limit. Try a shorter duration or a smaller frame size.'
              )
            : t('Video rendering failed. Please try again.')
        )
        return
      } finally {
        if (exportAbortRef.current === controller) exportAbortRef.current = null
      }
    }
    frame.postMessage(request, '*')
  }

  const resetPreview = () => {
    setPreviewFailed(false)
    setFailedScene(undefined)
    publishAfterRenderRef.current = false
    setErrorMessage('')
    ++renderIdRef.current
    exportAbortRef.current?.abort()
    // Replacing the iframe disposes its recorder, worker and audio context
    // even when the browser is using the real-time recording fallback.
    setIsSandboxReady(false)
    setIsPreviewReady(false)
    setIsRendering(false)
    setRenderProgress(0)
    setSandboxKey((key) => key + 1)
  }

  const changeOutput = (next: Resolution, fps?: number) => {
    if (isRendering || (resolution === next && exportFps === fps)) return
    setResolution(next)
    setExportFps(fps)
    if (!objectUrlRef.current) return
    URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = null
    setVideoUrl(null)
    setVideoBlob(null)
    resetPreview()
  }

  useEffect(() => {
    setResolution('original')
    setExportFps(undefined)
    if (!objectUrlRef.current) return
    publishAfterRenderRef.current = false
    setIsPreviewReady(false)
    URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = null
    setPublishOpen(false)
    setVideoUrl(null)
    setVideoBlob(null)
    setRenderProgress(0)
    setErrorMessage('')
  }, [program])

  return {
    canvasFrameRef,
    videoRef,
    sandboxKey,
    sourceSpec: animationSpec,
    animationSpec: videoUrl || isRendering ? downloadSpec : previewSpec,
    downloadSpec,
    resolution,
    changeOutput,
    scenes,
    activeScene,
    syncVideoScene,
    onTimeRef,
    playing,
    setPlaying,
    setListening,
    changeVolume,
    hasAudio,
    listening,
    audioError,
    missingAudio,
    isPreviewReady,
    isRendering,
    renderProgress,
    videoUrl,
    videoBlob,
    errorMessage,
    setErrorMessage,
    preview,
    resetPreview,
    exportVideo,
    requestPublish: () => void exportVideo(true),
    publishOpen,
    setPublishOpen,
    previewFailed,
    failedScene,
  }
}
