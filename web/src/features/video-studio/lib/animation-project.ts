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
  parseAnimationCode,
  parseAnimationModule,
  projectHeader,
  sceneFilename,
  type AnimationFiles,
  type AnimationProgram,
  type SharedProject,
  type VideoSpec,
} from '../types'

export function animationProgramFromProject(
  project: SharedProject
): AnimationProgram {
  const files = new Map(project.files.map((file) => [file.path, file.code]))
  const single = files.get('animation.js')
  if (single && files.size === 1) {
    const program = parseAnimationCode(single)
    if (program.code === undefined) throw new Error('Invalid animation project')
    return program
  }

  // Strip only the module exports added by animationProject. The worker
  // links these entry points itself, without importing the submitted main.js.
  const source = (path: string, entry: string) => {
    const code = files.get(path)?.trimEnd()
    const suffix = `\nexport { ${entry} }`
    if (!code?.endsWith(suffix)) throw new Error('Invalid animation project')
    return code.slice(0, -suffix.length).trimEnd()
  }
  const spec = JSON.parse(files.get('project.json') ?? '') as VideoSpec
  const parsed = parseAnimationCode(
    projectHeader(spec, source('shared.js', 'createShared'))
  )
  if (parsed.shared === undefined) throw new Error('Invalid animation project')

  const scenes = parsed.spec.scenes.map((_, index) =>
    parseAnimationModule(
      source(sceneFilename(index), 'renderScene'),
      'renderScene'
    )
  )
  const modules: AnimationFiles = { shared: parsed.shared, scenes }
  if (parsed.spec.audio) {
    modules.audio = parseAnimationModule(
      source('audio.js', 'composeAudio'),
      'composeAudio'
    )
  }
  return { spec: parsed.spec, files: modules }
}

export function animationProject(program: AnimationProgram): {
  worker: string | string[]
  sceneLines?: { first: number; last: number }[]
  sources: { path: string; code: string; title?: string }[]
} {
  if (!program.files) {
    return {
      worker: program.code,
      sources: [
        {
          path: 'animation.js',
          code: projectHeader(program.spec, program.code),
        },
      ],
    }
  }

  const { files, spec } = program
  const modules = [
    {
      path: 'shared.js',
      entry: 'createShared',
      binding: 'createShared',
      code: files.shared,
    },
    ...files.scenes.map((code, index) => ({
      path: sceneFilename(index),
      entry: 'renderScene',
      binding: `scene${index + 1}`,
      code,
      title: spec.scenes[index].title,
    })),
  ]
  if (files.audio) {
    modules.push({
      path: 'audio.js',
      entry: 'composeAudio',
      binding: 'score',
      code: files.audio,
    })
  }
  const starts = spec.scenes.map((scene) => scene.start)
  const scenes = files.scenes.map((_, index) => `scene${index + 1}`)
  const main = `const shared = createShared()
const scenes = [${scenes.join(', ')}]
const starts = ${JSON.stringify(starts)}

function renderFrame(ctx, time, width, height) {
  let index = starts.length - 1
  while (index > 0 && time < starts[index]) index--
  const start = starts[index]
  const end = starts[index + 1] ?? ${spec.durationSeconds}
  return scenes[index](ctx, time, width, height, shared, time - start, end - start)
}
${
  files.audio
    ? `
function composeAudio(note, duration) {
  score(note, duration, shared)
}
`
    : ''
}`
  // The opaque iframe cannot resolve filesystem imports. Link the same
  // entry points as private scopes only when building its offline Worker.
  const worker: string[] = []
  const sceneLines = []
  let line = 1
  for (const { entry, binding, code } of modules) {
    worker.push(`const ${binding} = (() => {`, code, `return ${entry}; })();`)
    // One wrapper line on either side of each file in the worker.
    const first = line + 1
    const last = first + (code.match(/\r\n|[\r\n\u2028\u2029]/gu)?.length ?? 0)
    if (entry === 'renderScene') sceneLines.push({ first, last })
    line = last + 2
  }
  worker.push(main)

  const imports = modules.map(({ entry, binding, path }) => {
    const name = entry === binding ? entry : `${entry} as ${binding}`
    return `import { ${name} } from './${path}'`
  })
  const exports = files.audio ? 'renderFrame, composeAudio' : 'renderFrame'
  const sources = [
    {
      path: 'main.js',
      code: `${imports.join('\n')}\n\n${main}\nexport { ${exports} }\n`,
    },
    { path: 'project.json', code: JSON.stringify(spec, null, 2) },
    ...modules.map((module) => ({
      ...module,
      code: `${module.code}\n\nexport { ${module.entry} }\n`,
    })),
  ]
  return { worker, sources, sceneLines }
}
