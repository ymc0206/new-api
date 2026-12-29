/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/

import { parse, tokenizer, tokTypes, type Program } from 'acorn'

export interface VideoSpec {
  durationSeconds: number
  fps: number
  width: number
  height: number
  renderer?: '2d' | 'webgl2' | 'svg'
  audio?: boolean
  scenes?: { start: number; title: string }[]
}

export interface AnimationFiles {
  shared: string
  scenes: string[]
  audio?: string
}

export type AnimationSpec = VideoSpec & {
  scenes: NonNullable<VideoSpec['scenes']>
  audio: boolean
}

export type AnimationProgram =
  | { spec: VideoSpec; code: string; files?: never }
  | { spec: AnimationSpec; files: AnimationFiles; code?: never }

export interface AnimationDraft {
  spec: VideoSpec
  filename: string
  code: string
  composing: boolean
  reviewPass?: number
  scene?: { start: number; title: string }
}

export const reasoningLevels = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type ReasoningLevel = (typeof reasoningLevels)[number]

export interface GenerationSettings {
  model: string
  group: string
  // Keep historical selections and model-default retries visible on works.
  effort: ReasoningLevel | 'none' | 'minimal' | 'default'
}
export interface AnimationWork extends GenerationSettings {
  prompt: string
  program: AnimationProgram
  publicationId?: number
}

export interface StudioDraft {
  prompt: string
  selectedGroup: string
  selectedModel: string
  effort: ReasoningLevel
  revision: string | null
  work: AnimationWork | null
}

export interface PublishedAnimation extends GenerationSettings {
  id: number
  title: string
  created_at: number
  mine: boolean
  author_id?: number
  local_render?: boolean
  review_status: 'pending' | 'approved' | 'rejected'
  unpublished_at: number | null
  cover: string
}

export interface SharedProject {
  prompt: string
  files: { path: string; title?: string; code: string }[]
}

export const DEFAULT_VIDEO_SPEC: VideoSpec = {
  durationSeconds: 30,
  fps: 24,
  width: 1920,
  height: 1080,
  audio: true,
}

export const MIN_VIDEO_DURATION_SECONDS = 1
export const MAX_VIDEO_DURATION_SECONDS = 120
export const MIN_VIDEO_FPS = 12
export const MAX_VIDEO_FPS = 60
export const MIN_VIDEO_DIMENSION = 480
export const MAX_VIDEO_DIMENSION = 3840
export const MAX_VIDEO_PIXEL_COUNT = 3840 * 2160
export const MAX_ANIMATION_CODE_LENGTH = 48_000
export const MAX_VIDEO_BLOB_BYTES = 250 * 1024 * 1024

export const resolutions = {
  '720p': 720,
  '1080p': 1080,
  '2K': 1440,
  '4K': 2160,
} as const
export type Resolution = keyof typeof resolutions | 'original'

export function outputSpec(
  spec: VideoSpec,
  resolution: Resolution | 'preview',
  fps = spec.fps
): VideoSpec {
  if (resolution === 'original') return { ...spec, fps }
  const short = Math.min(spec.width, spec.height)
  const long = Math.max(spec.width, spec.height)
  const target = resolution === 'preview' ? 1080 : resolutions[resolution]
  const scale = Math.max(
    MIN_VIDEO_DIMENSION / short,
    Math.min(
      target / short,
      (target * 16) / 9 / long,
      resolution === 'preview' ? 1 : Infinity
    )
  )
  if (resolution === 'preview' && scale === 1) return spec
  return {
    ...spec,
    width: 2 * Math.round((spec.width * scale) / 2),
    height: 2 * Math.round((spec.height * scale) / 2),
    fps,
  }
}

export function getVideoBitrate(
  width: number,
  height: number,
  fps: number,
  durationSeconds: number
) {
  const qualityTarget = width * height * fps * 0.25
  const fileLimit = (MAX_VIDEO_BLOB_BYTES * 8 * 0.85) / durationSeconds
  return Math.floor(
    Math.min(30_000_000, Math.max(2_000_000, qualityTarget), fileLimit)
  )
}

const videoSpecHeader =
  /^(?:\/\/[^\r\n]*\r?\n\s*)*?\/\/[ \t]*video-spec[ \t]*[:：]\s*(\{[^\r\n]*\})[ \t]*(?:\r?\n|$)/iu

export class AnimationSourceError extends Error {
  readonly position?: string

  constructor(message: string, position?: string) {
    super(message)
    this.position = position
  }
}

export class MissingSceneEntryError extends AnimationSourceError {
  constructor() {
    super('The scene needs a synchronous top-level renderScene function.')
  }
}

// Some model responses use ESM syntax even though the worker links local
// declarations. Strip only local exports identified by the parser. Imports
// and re-exports still fail strict script validation.
function localModuleSource(code: string, scene = false) {
  if (!/\bexport\b/u.test(code)) return code
  let module: Program
  try {
    module = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
  } catch {
    return code
  }
  const parts: string[] = []
  let cursor = 0
  let defaultName: string | undefined
  let sceneName: string | undefined
  for (const node of module.body) {
    let end: number
    let replacement = ''
    if (node.type === 'ExportNamedDeclaration' && !node.source) {
      for (const { local, exported } of node.specifiers) {
        if (local.type !== 'Identifier' || exported.type !== 'Identifier') {
          continue
        }
        if (exported.name === 'renderScene') sceneName = local.name
        if (exported.name === 'default') defaultName = local.name
      }
      end = node.declaration?.start ?? node.end
    } else if (
      node.type === 'ExportDefaultDeclaration' &&
      node.declaration.type === 'Identifier'
    ) {
      defaultName = node.declaration.name
      end = node.end
    } else if (
      node.type === 'ExportDefaultDeclaration' &&
      node.declaration.type === 'FunctionDeclaration' &&
      node.declaration.id
    ) {
      defaultName = node.declaration.id.name
      end = node.declaration.start
    } else if (
      scene &&
      node.type === 'ExportDefaultDeclaration' &&
      (node.declaration.type === 'FunctionDeclaration' ||
        node.declaration.type === 'FunctionExpression' ||
        node.declaration.type === 'ArrowFunctionExpression')
    ) {
      replacement = `const renderScene = ${code.slice(node.declaration.start, node.declaration.end)};`
      end = node.end
    } else continue
    parts.push(code.slice(cursor, node.start), replacement)
    cursor = end
  }
  parts.push(code.slice(cursor))
  const source = parts.join('').trim()
  const alias = sceneName ?? defaultName
  if (!scene || !alias || alias === 'renderScene') return source
  const entries = animationEntryPoints(source)
  if (entries.has('renderScene') || !entries.has(alias)) return source
  return `${source}\nconst renderScene = function () { return ${alias}(...arguments) }`
}

// The worker passes arguments by position. Only the top-level bindings matter,
// not parameter spelling or the order of helpers in the generated source.
function animationEntryPoints(code: string) {
  let program: Program
  try {
    program = parse(code, {
      ecmaVersion: 'latest',
      strict: true,
      allowHashBang: false,
    })
  } catch (error) {
    const { pos, loc } = error as {
      pos?: number
      loc?: { line: number; column: number }
    }
    throw new AnimationSourceError(
      pos === code.length
        ? 'The generated JavaScript is incomplete.'
        : 'The generated JavaScript contains a syntax error.',
      loc && `${loc.line}:${loc.column + 1}`
    )
  }

  const entries = new Map<string, number>()
  for (const statement of program.body) {
    if (
      statement.type === 'FunctionDeclaration' &&
      !statement.async &&
      !statement.generator
    ) {
      entries.set(statement.id.name, statement.params.length)
    }
    if (statement.type !== 'VariableDeclaration') continue
    for (const { id, init } of statement.declarations) {
      if (
        id.type === 'Identifier' &&
        (init?.type === 'FunctionExpression' ||
          init?.type === 'ArrowFunctionExpression') &&
        !init.async &&
        !init.generator
      ) {
        entries.set(id.name, init.params.length)
      }
    }
  }
  return entries
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseVideoSpec(json: string): VideoSpec {
  let rawSpec: unknown
  try {
    rawSpec = JSON.parse(json)
  } catch {
    // Some models omit the closing quote of a numeric key, e.g. "start:6.
    // Repair only that delimiter. Never infer missing values or evaluate JS.
    const repaired = json.replaceAll(
      /([{,]\s*")(start|durationSeconds|fps|width|height)(?=\s*:\s*\d)/gu,
      '$1$2"'
    )
    try {
      rawSpec = JSON.parse(repaired)
    } catch {
      throw new Error('The generated video specification is invalid.')
    }
  }

  if (!isRecord(rawSpec)) {
    throw new Error('The generated video specification is invalid.')
  }

  const { durationSeconds, fps, width, height } = rawSpec
  if (
    typeof durationSeconds !== 'number' ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < MIN_VIDEO_DURATION_SECONDS ||
    durationSeconds > MAX_VIDEO_DURATION_SECONDS ||
    Math.round(durationSeconds * 100) / 100 !== durationSeconds
  ) {
    throw new Error('Video duration must be between 1 and 120 seconds.')
  }
  if (
    !Number.isInteger(fps) ||
    (fps as number) < MIN_VIDEO_FPS ||
    (fps as number) > MAX_VIDEO_FPS
  ) {
    throw new Error('Video frame rate must be between 12 and 60 fps.')
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    (width as number) < MIN_VIDEO_DIMENSION ||
    (height as number) < MIN_VIDEO_DIMENSION ||
    (width as number) > MAX_VIDEO_DIMENSION ||
    (height as number) > MAX_VIDEO_DIMENSION ||
    (width as number) * (height as number) > MAX_VIDEO_PIXEL_COUNT
  ) {
    throw new Error(
      'Video dimensions exceed the supported size or pixel count.'
    )
  }

  const { audio, renderer, scenes } = rawSpec
  if (
    (renderer !== undefined &&
      renderer !== '2d' &&
      renderer !== 'webgl2' &&
      renderer !== 'svg') ||
    (audio !== undefined && typeof audio !== 'boolean')
  ) {
    throw new Error('The generated video specification is invalid.')
  }
  const spec: VideoSpec = {
    durationSeconds,
    fps: fps as number,
    width: width as number,
    height: height as number,
  }
  if (renderer) spec.renderer = renderer
  if (scenes !== undefined) {
    if (!Array.isArray(scenes) || !scenes.length || scenes.length > 24) {
      throw new Error('The generated video specification is invalid.')
    }
    spec.scenes = []
    let previous = -1
    for (const scene of scenes) {
      if (
        !isRecord(scene) ||
        typeof scene.title !== 'string' ||
        !scene.title.trim() ||
        scene.title.length > 80 ||
        typeof scene.start !== 'number' ||
        !Number.isFinite(scene.start) ||
        (previous < 0 && scene.start !== 0) ||
        scene.start <= previous ||
        scene.start >= durationSeconds
      ) {
        throw new Error('The generated video specification is invalid.')
      }
      previous = scene.start
      spec.scenes.push({ start: scene.start, title: scene.title.trim() })
    }
  }

  if (audio !== undefined) spec.audio = audio
  return spec
}

// Inspect only completed metadata and explicit drawing markers. Never run a
// partial program, or infer progress from elapsed time or response length.
export function readAnimationDraft(content: string): AnimationDraft | null {
  const output = content.trimStart().replace(/^```(?:js|javascript)?\s*/iu, '')
  const header = output.match(videoSpecHeader)
  if (!header) return null
  let spec: VideoSpec
  try {
    spec = parseVideoSpec(header[1])
  } catch {
    return null
  }
  const code = output.slice(header[0].length)
  const composing =
    /^[ \t]*(?:function\s+composeAudio\s*\(|(?:const|let|var)\s+composeAudio\s*=)/mu.test(
      code
    )
  const marker = [
    ...code.matchAll(/^[ \t]*\/\/[ \t]*scene[ \t]+(\d{1,2})[ \t]*$/gimu),
  ].at(-1)
  const scene =
    marker && !composing ? spec.scenes?.[Number(marker[1]) - 1] : undefined
  const filename =
    scene || composing || /\brenderFrame\b/u.test(code)
      ? 'animation.js'
      : 'shared.js'
  return { spec, code, composing, scene, filename }
}

function readSource(content: string) {
  const trimmed = content.trim()
  // Accept brief prose around exactly one fenced JS file. Never concatenate
  // multiple code blocks or silently discard a second implementation.
  const fences = [...trimmed.matchAll(/^[ \t]*```([^\r\n]*)$/gmu)]
  let output = trimmed
  if (
    fences.length === 2 &&
    /^(?:javascript|js)?$/iu.test(fences[0][1].trim()) &&
    !fences[1][1].trim()
  ) {
    output = trimmed
      .slice(fences[0].index + fences[0][0].length, fences[1].index)
      .trim()
  } else if (fences.length === 1 && trimmed.endsWith('```')) {
    const inline = trimmed.match(/^```(?:javascript|js)?\s*([\s\S]*?)```$/iu)
    if (inline && !inline[1].includes('```')) output = inline[1].trim()
  }

  if (output.length > MAX_ANIMATION_CODE_LENGTH) {
    throw new Error('The generated animation code is too large.')
  }

  return output
}

// A JS smooth() helper is not visible inside GLSL. In GLSL ES 3.00 smooth
// is an interpolation qualifier, so a call to it cannot compile. Restrict
// this repair to shader text, never JS expressions or user-defined macros.
function normalizeShaderSource(code: string) {
  if (!/\bvoid\s+main\s*\(/u.test(code)) {
    return code
  }
  const parts: string[] = []
  let cursor = 0
  for (const token of tokenizer(code, { ecmaVersion: 'latest' })) {
    if (token.type !== tokTypes.template && token.type !== tokTypes.string) {
      continue
    }
    const text = code.slice(token.start, token.end)
    if (
      !/\bvoid\s+main\s*\(/u.test(text) ||
      /#\s*define\s+smooth\b/u.test(text)
    ) {
      continue
    }
    // Only fix a standalone vector constructor. A swizzle or indexing
    // after the constructor can legitimately produce a float.
    const shader = text
      .replaceAll(/\bsmooth(?=\s*\()/gu, 'smoothstep')
      .replaceAll(
        /\bfloat(\s+\w+\s*=\s*)(vec[234])(?=\s*\((?:[^();]|\([^();]*\))*\)\s*;)/gu,
        '$2$1$2'
      )
    parts.push(code.slice(cursor, token.start), shader)
    cursor = token.end
  }
  return parts.join('') + code.slice(cursor)
}

export function parseAnimationModule(
  content: string,
  entry: 'renderScene' | 'composeAudio'
) {
  let code = localModuleSource(readSource(content), entry === 'renderScene')
  const entries = animationEntryPoints(code)
  if (!entries.has(entry)) {
    if (entry === 'composeAudio') {
      throw new Error(
        'The model omitted the soundtrack. Try again or request a silent video.'
      )
    }
    // Legacy frame functions share the first four positional arguments.
    const arity = entries.get('renderFrame') ?? 0
    if (
      arity < 4 ||
      arity > 7 ||
      entries.has('createShared') ||
      entries.has('composeAudio')
    ) {
      throw new MissingSceneEntryError()
    }
    code += '\nconst renderScene = (...args) => renderFrame(...args)'
    animationEntryPoints(code)
  }
  if (code.length > MAX_ANIMATION_CODE_LENGTH) {
    throw new Error('The generated animation code is too large.')
  }
  return entry === 'renderScene' ? normalizeShaderSource(code) : code
}

export function parseAnimationCode(
  content: string
):
  | { spec: VideoSpec; code: string; shared?: never }
  | { spec: AnimationSpec; shared: string; code?: never } {
  const output = readSource(content)
  const header = output.match(videoSpecHeader)
  if (!header) {
    throw new Error(
      'The generated animation must start with a valid video specification.'
    )
  }

  const spec = parseVideoSpec(header[1])
  const code = localModuleSource(output.slice(header[0].length).trim())
  // A complete storyboard may be returned without shared helpers. It can
  // still drive the scene and score requests with an empty shared object.
  if (!code && spec.scenes) {
    return {
      spec: { ...spec, scenes: spec.scenes, audio: spec.audio ?? true },
      shared: 'function createShared() { return {} }',
    }
  }
  const entries = animationEntryPoints(code)
  if (entries.has('createShared')) {
    if (
      !spec.scenes ||
      entries.has('renderFrame') ||
      entries.has('renderScene') ||
      entries.has('composeAudio')
    ) {
      throw new Error('The generated video specification is invalid.')
    }
    return {
      spec: { ...spec, scenes: spec.scenes, audio: spec.audio ?? true },
      shared: code,
    }
  }

  // Older models can return a complete, single-file animation.
  if (!entries.has('renderFrame')) {
    throw new Error(
      'The model did not provide a usable renderFrame function. Try generating the animation again.'
    )
  }

  const hasComposer = entries.has('composeAudio')
  if (spec.audio === true && !hasComposer) {
    throw new Error(
      'The model omitted the soundtrack. Try again or request a silent video.'
    )
  }
  if (spec.audio === undefined && hasComposer) spec.audio = true
  return { code, spec }
}

export function sceneFilename(index: number) {
  return `scenes/${String(index + 1).padStart(2, '0')}.js`
}

export function projectHeader(spec: VideoSpec, source: string) {
  return `// video-spec: ${JSON.stringify(spec)}\n${source}`
}
