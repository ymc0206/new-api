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
import { describe, expect, it, vi } from 'vitest'

import {
  animationProject,
  animationProgramFromProject,
} from '../lib/animation-project'
import { ANIMATION_CODE_SYSTEM_PROMPT } from '../lib/animation-prompts'
import { SAMPLE_ANIMATION_CODE } from '../lib/eclipse'
import { generateProject } from '../lib/generate-project'
import { synthesizeSoundtrack } from '../lib/soundtrack'
import {
  MAX_ANIMATION_CODE_LENGTH,
  DEFAULT_VIDEO_SPEC,
  getVideoBitrate,
  outputSpec,
  parseAnimationCode,
  parseAnimationModule,
  readAnimationDraft,
} from '../types'

const captureKeyframes = vi.hoisted(() => vi.fn())
vi.mock('../lib/keyframes', () => ({ captureKeyframes }))

const validCode = `function renderFrame(ctx, time, width, height) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
}`
const validOutput = `// video-spec: {"durationSeconds":18,"fps":24,"width":1080,"height":1920}
${validCode}`

describe('parseAnimationCode', () => {
  it('limits previews to 1080p and scales portrait, square and widescreen output independently of fps', () => {
    const spec = { ...DEFAULT_VIDEO_SPEC, width: 2160, height: 3840, fps: 60 }
    expect(outputSpec(spec, 'preview')).toMatchObject({
      width: 1080,
      height: 1920,
      fps: 60,
    })
    expect(outputSpec(spec, '720p', 24)).toMatchObject({
      width: 720,
      height: 1280,
      fps: 24,
    })
    expect(outputSpec(DEFAULT_VIDEO_SPEC, '2K', 30)).toMatchObject({
      width: 2560,
      height: 1440,
      fps: 30,
    })
    expect(outputSpec(DEFAULT_VIDEO_SPEC, '4K', 60)).toMatchObject({
      width: 3840,
      height: 2160,
      fps: 60,
    })
    expect(
      outputSpec({ ...spec, width: 1080, height: 1080 }, '4K')
    ).toMatchObject({ width: 2160, height: 2160 })
    expect(
      outputSpec({ ...spec, width: 1280, height: 720 }, 'preview')
    ).toMatchObject({ width: 1280, height: 720 })
    expect(spec).toMatchObject({ width: 2160, height: 3840, fps: 60 })
  })

  it('preserves SVG scene output through publication and playback', async () => {
    const files = [
      '// video-spec: {"width":960,"height":540,"fps":24,"durationSeconds":3,"renderer":"svg","audio":false,"scenes":[{"start":0,"title":"Orbit"}]}',
      `function renderScene(){return "<circle r='20'/>"}`,
    ]
    const program = await generateProject(
      { model: 'test', instruction: 'SVG', stream: true },
      async () => files.shift() ?? ''
    )
    const project = animationProject(program)
    expect(
      animationProgramFromProject({ prompt: 'Orbit', files: project.sources })
    ).toEqual(program)
    expect(program.spec.renderer).toBe('svg')
  })

  it('defaults to a clear 1080p canvas and targets high-quality video bitrate', () => {
    expect(DEFAULT_VIDEO_SPEC).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 24,
    })
    expect(getVideoBitrate(1920, 1080, 30, 30)).toBe(15_552_000)
    expect(getVideoBitrate(1920, 1080, 30, 120)).toBeLessThan(
      getVideoBitrate(1920, 1080, 30, 30)
    )
  })

  it('accepts prompt-specific video settings and Canvas code in a JavaScript fence', () => {
    expect(
      parseAnimationCode(`\`\`\`javascript\n${validOutput}\n\`\`\``)
    ).toEqual({
      code: validCode,
      spec: {
        durationSeconds: 18,
        fps: 24,
        width: 1080,
        height: 1920,
      },
    })
  })

  it.each([
    '// scene 1\nconst color = "#abc";\nfunction renderFrame(c,t,w,h){ c.fillStyle=color; c.fillRect(0,0,w,h) }',
    'function draw(ctx) { ctx.save(); ctx.restore() }\nconst renderFrame = (ctx, t) => draw(ctx)',
    'const renderFrame = function (ctx, time, width, height) {}',
  ])(
    'accepts a callable frame entry without rewriting the program: %s',
    (code) => {
      expect(
        parseAnimationCode(validOutput.replace(validCode, code)).code
      ).toBe(code)
    }
  )

  it('recognizes a soundtrack declared as an arrow during streaming and on completion', () => {
    const content = `${validOutput}\nconst composeAudio = (note, duration) => note("pad", 0, duration, 220)`
    expect(readAnimationDraft(content)?.composing).toBe(true)
    expect(parseAnimationCode(content).spec.audio).toBe(true)
  })

  it.each([
    '// function renderFrame(ctx, time, width, height) {}',
    'const example = "function renderFrame(ctx, time, width, height) {}"',
    'function outer(){ function renderFrame(ctx, time, width, height) {} }',
    'async function renderFrame(ctx,t,w,h){}',
    'function* renderFrame(ctx,t,w,h){}',
    'const renderFrame = 42',
  ])('rejects programs with no synchronous top-level entry: %s', (code) => {
    expect(() =>
      parseAnimationCode(validOutput.replace(validCode, code))
    ).toThrow(/renderFrame/)
  })

  it('rejects incomplete JavaScript before replacing the current preview', () => {
    expect(() => parseAnimationCode(validOutput.slice(0, -1))).toThrow(
      /incomplete/
    )
  })

  it('does not treat an example in a comment as a soundtrack', () => {
    const withAudio = validOutput.replace(
      '{"duration',
      '{"audio":true,"duration'
    )
    const content = `${withAudio}\n// function composeAudio(note, duration) {}`
    expect(readAnimationDraft(content)?.composing).toBe(false)
    expect(() => parseAnimationCode(content)).toThrow(/soundtrack/)
  })

  it('requires a video specification in the generated response', () => {
    expect(() => parseAnimationCode(validCode)).toThrow(
      'The generated animation must start with a valid video specification.'
    )
  })

  it('reads a commented file name and header spacing consistently while streaming and on completion', () => {
    const source = `// shared.js\r\n${validOutput
      .replace('// video-spec:', '//Video-spec ：')
      .replace('}\n', '}  \r\n')}`
    expect(readAnimationDraft(source)?.spec).toEqual(
      parseAnimationCode(validOutput).spec
    )
    expect(parseAnimationCode(source)).toEqual(parseAnimationCode(validOutput))
  })

  it('accepts fractional durations chosen for the prompt', () => {
    const program = parseAnimationCode(
      validOutput.replace('"durationSeconds":18', '"durationSeconds":7.25')
    )

    expect(program.spec.durationSeconds).toBe(7.25)
  })

  it('rejects a duration outside the supported rendering limit', () => {
    expect(() =>
      parseAnimationCode(
        validOutput.replace('"durationSeconds":18', '"durationSeconds":121')
      )
    ).toThrow('Video duration must be between 1 and 120 seconds.')
  })

  it('rejects dimensions above the supported pixel budget', () => {
    expect(() =>
      parseAnimationCode(
        validOutput.replace(
          '"width":1080,"height":1920',
          '"width":3840,"height":2162'
        )
      )
    ).toThrow('Video dimensions exceed the supported size or pixel count.')
  })

  it('rejects generated code above the renderer size limit', () => {
    const oversizedCode = validOutput.replace(
      'ctx.fillStyle',
      'x'.repeat(MAX_ANIMATION_CODE_LENGTH)
    )

    expect(() => parseAnimationCode(oversizedCode)).toThrow(
      'The generated animation code is too large.'
    )
  })
})

describe('animation artwork defaults', () => {
  it('keeps playback progress UI out of the sample and generated artwork', () => {
    expect(SAMPLE_ANIMATION_CODE).not.toContain('progress')
    expect(SAMPLE_ANIMATION_CODE).not.toContain('height * 0.9')
    expect(ANIMATION_CODE_SYSTEM_PROMPT).toContain(
      'Do not add playback controls, progress bars, or interface chrome to the artwork unless the user requests them.'
    )
  })
})

describe('studio project', () => {
  it('keeps a 4K WebGL composition and its timed chapters together', () => {
    const spec = {
      width: 3840,
      height: 2160,
      fps: 24,
      durationSeconds: 6.12,
      renderer: 'webgl2',
      audio: true,
      scenes: [
        { start: 0, title: 'Sky' },
        { start: 3, title: 'Sea' },
      ],
    }
    const code = `${
      validCode
    }\nfunction composeAudio(note,duration) { note("pad",0,duration,220) }`
    expect(
      parseAnimationCode(`// video-spec: ${JSON.stringify(spec)}\n${code}`)
    ).toEqual({ spec, code })
  })
  it.each([
    { renderer: 'html' },
    { audio: 'yes' },
    { scenes: [{ start: 1, title: 'gap' }] },
    {
      scenes: [
        { start: 0, title: 'a' },
        { start: 18, title: 'b' },
      ],
    },
  ])('rejects unsupported project options %j', (extra) => {
    expect(() =>
      parseAnimationCode(
        validOutput.replace(
          '{"duration',
          `${JSON.stringify(extra).slice(0, -1)},"duration`
        )
      )
    ).toThrow()
  })
  it('requires an actual composition when sound is declared', () => {
    expect(() =>
      parseAnimationCode(
        validOutput.replace('{"duration', '{"audio":true,"duration')
      )
    ).toThrow(/soundtrack/)
  })
})

describe('local stereo synthesis', () => {
  it('aligns notes to the video timeline, pans and limits overlapping voices', () => {
    const [left, right] = synthesizeSoundtrack((note) => {
      for (let i = 0; i < 6; i++) note('bell', 0.25, 0.5, 440, 1, -1)
      note('sweep', 0.8, 1, 110, 1, 1, 880)
    }, 1)
    expect(left).toHaveLength(48000)
    expect(left.slice(0, 12000).every((x) => x === 0)).toBe(true)
    expect(Math.max(...left)).toBeGreaterThan(0.5)
    expect(Math.max(...left)).toBeLessThan(1)
    expect(right.slice(0, 38400).every((x) => x === 0)).toBe(true)
    expect(right.some((x) => x > 0)).toBe(true)
    expect(right.at(-1)).toBe(0)
  })
  it('rejects silent or invalid compositions', () => {
    expect(() => synthesizeSoundtrack(() => {}, 1)).toThrow()
    expect(() =>
      synthesizeSoundtrack((note) => note('pad', 0, 1, Number.NaN), 1)
    ).toThrow()
    expect(() =>
      synthesizeSoundtrack((note) => note('bell', 0, 1, 400, 0), 1)
    ).toThrow()
  })
})

describe('modular animation projects', () => {
  const request = {
    model: 'test',
    group: 'default',
    reasoning_effort: 'high',
    stream: true,
    instruction: 'A sunrise',
  }
  const plan =
    '// video-spec: {"width":960,"height":540,"durationSeconds":6,"fps":24,"audio":true,"scenes":[{"start":0,"title":"Dawn"},{"start":2,"title":"Sun"}]}\nfunction createShared(){return {sky:"#ffeedd"}}'
  const first =
    'function renderScene(ctx,t,w,h,shared){ctx.fillStyle=shared.sky}'
  const last = 'const renderScene = (ctx) => {ctx.fillStyle="gold"}'
  const audio =
    'function composeAudio(note, duration){note("pad",0,duration,220)}'

  it('keeps WebGL scenes and visual revisions on the selected drawing API', async () => {
    const header = plan.replace('"fps":24', '"fps":24,"renderer":"webgl2"')
    const scene = 'function renderScene(gl){gl.clear(gl.COLOR_BUFFER_BIT)}'
    const files = [header, scene, scene, audio, 'KEEP']
    const write = vi.fn<Parameters<typeof generateProject>[1]>(
      async () => files.shift() ?? ''
    )
    const program = await generateProject(request, write)
    captureKeyframes
      .mockReset()
      .mockResolvedValue([{ time: 0, url: 'data:image/jpeg;base64,AA==' }])
    await generateProject(
      {
        ...request,
        previous: {
          model: 'test',
          group: 'default',
          prompt: request.instruction,
          effort: 'high',
          program,
        },
        reviewIndex: 0,
      },
      write
    )
    for (const index of [1, 2, 4]) {
      const [payload] = write.mock.calls[index]
      const prompt = payload.messages[0].content
      expect(prompt).toContain('WebGL2RenderingContext')
      expect(prompt).not.toContain('SVG inner markup')
      expect(prompt).not.toContain('ctx is a Canvas 2D')
    }
  })

  it('links a single fenced scene with local JS exports without changing its code', async () => {
    const files = [
      plan,
      `Here is the file:\n\`\`\`js\nexport default ${first}\n\`\`\`\nDone.`,
      `export ${last}`,
      `${audio}\nexport { composeAudio }`,
    ]
    const result = await generateProject(
      request,
      async () => files.shift() ?? ''
    )
    expect(result.files?.scenes).toEqual([first, last])
    expect(result.files?.audio).toBe(audio)
  })

  it('accepts an inline fence and a separate default export of a declared scene', () => {
    const source = `\`\`\`js ${first} export default renderScene;\`\`\``
    expect(parseAnimationModule(source, 'renderScene')).toBe(first)
  })

  it.each([
    'export default function(ctx,t,w,h){ctx.fillRect(t,0,w,h)}',
    'export default (ctx,t,w,h) => ctx.fillRect(t,0,w,h)',
    'function args(ctx,t,w,h){ctx.fillRect(t,0,w,h)}; export default args',
    'function paint(ctx,t,w,h){ctx.fillRect(t,0,w,h)}; export {paint as renderScene}',
    'const paint = (ctx,t,w,h) => ctx.fillRect(t,0,w,h); export default paint',
    'function renderFrame(ctx,t,w,h){ctx.fillRect(t,0,w,h)}',
  ])(
    'links an unambiguous scene entry through a gallery round trip: %s',
    async (source) => {
      const files = [plan, source, last, audio]
      const program = await generateProject(
        request,
        async () => files.shift() ?? ''
      )
      const project = animationProject(program)
      expect(
        animationProgramFromProject({
          prompt: 'Sunrise',
          files: project.sources,
        })
      ).toEqual(program)
      const ctx = { fillRect: vi.fn() }
      // Only run the fixed fixtures above, through the same linker as the worker.
      const draw = new Function(
        `${[...project.worker].join('\n')}\nreturn renderFrame`
      )()
      draw(ctx, 1, 960, 540)
      expect(ctx.fillRect).toHaveBeenCalledWith(1, 0, 960, 540)
    }
  )

  it.each([
    'export default async function(ctx,t,w,h){}',
    'export default function* draw(ctx,t,w,h){}',
    'const draw = 42; export {draw as renderScene}',
    'function renderFrame(ctx,t,w,h){}; function createShared(){}',
    'function renderFrame(ctx,t,w,h,a,b,c,d){}',
    'function helper(ctx,t,w,h){}',
    'function outer(){function renderScene(){}}',
    'export { renderScene } from "./elsewhere.js"',
    'function renderFrame(ctx,t,w,h){}; const renderScene = false',
  ])(
    'does not guess a scene from an unsafe or ambiguous entry: %s',
    (source) => {
      expect(() => parseAnimationModule(source, 'renderScene')).toThrow()
    }
  )

  it('rejects ambiguous files, imports and missing synchronous entry points', () => {
    expect(() =>
      parseAnimationModule(
        `\`\`\`js\n${first}\n\`\`\`\n\`\`\`js\n${last}\n\`\`\``,
        'renderScene'
      )
    ).toThrow()
    expect(() =>
      parseAnimationModule(
        `import x from "other"; export ${first}`,
        'renderScene'
      )
    ).toThrow()
    expect(() =>
      parseAnimationModule('async function renderScene(){}', 'renderScene')
    ).toThrow(/renderScene/)
    expect(() =>
      parseAnimationModule(
        'function renderScene(){\nctx.fill();',
        'renderScene'
      )
    ).toThrow(/incomplete/)
  })

  it('honors explicit pacing across scene modules and the score even if the model merges the whole film', async () => {
    const instruction =
      '15秒，前3秒抓住眼球，3—7秒展开创意，7—11秒视觉演化，11—13秒达到高潮，最后2秒优雅收尾，形成循环。'
    const merged =
      '// video-spec: {"width":960,"height":540,"durationSeconds":15,"fps":60,"audio":true,"scenes":[{"start":0,"title":"Butterfly"}]}\nfunction createShared(){return {}}'
    const calls: string[] = []
    const program = await generateProject(
      { ...request, instruction },
      async (payload, file) => {
        if (!file) return merged
        calls.push(file.filename)
        const context = payload.messages.find(
          (message) => message.role === 'assistant'
        )
        expect(context?.content).toContain('"start":13')
        return file.composing ? audio : first
      }
    )
    expect(program.spec.scenes).toEqual([
      { start: 0, title: '抓住眼球' },
      { start: 3, title: '展开创意' },
      { start: 7, title: '视觉演化' },
      { start: 11, title: '达到高潮' },
      { start: 13, title: '优雅收尾' },
    ])
    expect(calls).toEqual([
      'scenes/01.js',
      'scenes/02.js',
      'scenes/03.js',
      'scenes/04.js',
      'scenes/05.js',
      'audio.js',
    ])
  })

  it('uses the requested fractional boundaries for single-file playback without splitting JavaScript', async () => {
    const program = await generateProject(
      { ...request, instruction: '0–1.5s Dawn, 1.5s to 18s Sunrise.' },
      async () => validOutput
    )
    expect(program.spec.scenes).toEqual([
      { start: 0, title: 'Dawn' },
      { start: 1.5, title: 'Sunrise' },
    ])
    expect(program.code).toBe(validCode)
  })

  it.each([
    '前3秒闪光，2-6秒落幕',
    '前1秒破晓，最后2秒落幕',
    '0–2秒日出，2–9秒日落',
    '3–6秒晨光，最后1秒闪光',
  ])(
    'keeps the planned timing for incomplete or conflicting directions: %s',
    async (instruction) => {
      const files = [plan, first, last, audio]
      const program = await generateProject(
        { ...request, instruction },
        async () => files.shift() ?? ''
      )
      expect(program.spec.scenes).toEqual([
        { start: 0, title: 'Dawn' },
        { start: 2, title: 'Sun' },
      ])
    }
  )

  it('validates the last revision locally and never spends more than two visual requests', async () => {
    const previous = {
      model: 'test',
      group: 'default',
      prompt: 'A clock',
      effort: 'high' as const,
      program: {
        spec: { ...DEFAULT_VIDEO_SPEC, audio: false },
        code: validCode,
      },
    }
    const work = { ...request, previous, reviewIndex: 0 }
    const frames = [{ time: 3, url: 'data:image/jpeg;base64,AA==' }]
    captureKeyframes.mockReset().mockResolvedValue(frames)
    const write = vi
      .fn()
      .mockResolvedValueOnce(validCode.replace('#000', '#aaa'))
      .mockResolvedValueOnce(validCode.replace('#000', '#bbb'))
    const result = await generateProject(work, write)
    expect(result.code).toContain('#bbb')
    expect(write).toHaveBeenCalledTimes(2)
    expect(captureKeyframes).toHaveBeenCalledTimes(3)
    expect(captureKeyframes.mock.calls[2][0].code).toBe(result.code)
    expect(previous.program.code).toBe(validCode)
  })

  it('stops before another paid request if the candidate cannot render', async () => {
    const previous = {
      model: 'test',
      group: 'default',
      prompt: 'A clock',
      effort: 'high' as const,
      program: {
        spec: { ...DEFAULT_VIDEO_SPEC, audio: false },
        code: validCode,
      },
    }
    captureKeyframes
      .mockReset()
      .mockResolvedValueOnce([{ time: 3, url: 'data:image/jpeg;base64,AA==' }])
      .mockRejectedValueOnce(new Error('Frame failed'))
    const write = vi
      .fn()
      .mockResolvedValueOnce('function renderFrame(){throw Error()}')
    await expect(
      generateProject({ ...request, previous, reviewIndex: 0 }, write)
    ).rejects.toThrow('Frame failed')
    expect(previous.program.code).toBe(validCode)
    expect(write).toHaveBeenCalledOnce()
  })

  it('uses a storyboard-only reply with a missing key quote, without inventing timing or skipping the soundtrack', async () => {
    const header =
      '// video-spec: {"durationSeconds":15,"fps":24,"width":1920,"height":1080,"renderer":"2d","audio":true,"scenes":[{"start":0,"title":"Emergence"},{"start":3,"title":"Flow & Form"},{"start:6,"title":"Fracture & Rebirth"},{"start":9,"title":"Harmony in Motion"},{"start":12,"title":"Final Still"}]}'
    const files = [header, first, first, first, first, last, audio]
    const program = await generateProject(
      request,
      async () => files.shift() ?? ''
    )
    expect(program.spec).toEqual(readAnimationDraft(header)?.spec)
    expect(program.spec.scenes?.map((scene) => scene.start)).toEqual([
      0, 3, 6, 9, 12,
    ])
    expect(program.files?.scenes).toHaveLength(5)
    expect(program.files?.audio).toEqual(audio)
    expect(() =>
      parseAnimationCode(header.replace('"start:6', '"start:18'))
    ).toThrow(/specification is invalid/)
    expect(() =>
      parseAnimationCode(header.replace('"start:6', '"start:'))
    ).toThrow(/specification is invalid/)
    expect(() =>
      parseAnimationCode(`${header}\nfunction createShared(){`)
    ).toThrow(/incomplete/)
    expect(() => parseAnimationCode(validOutput.split('\n')[0])).toThrow(
      /renderFrame/
    )
  })

  it('restores the drawing and audio modules from the published files', async () => {
    const files = [plan, first, last, audio]
    const program = await generateProject(
      request,
      async () => files.shift() ?? ''
    )
    const project = {
      prompt: 'Sunrise',
      files: animationProject(program).sources,
    }
    expect(animationProgramFromProject(project)).toEqual(program)
    project.files.pop()
    expect(() => animationProgramFromProject(project)).toThrow()
  })

  it('restores a single-file animation from its published source', () => {
    const single = {
      code: validCode,
      spec: { durationSeconds: 18, fps: 24, width: 1080, height: 1920 },
    }
    expect(
      animationProgramFromProject({
        prompt: 'Night',
        files: animationProject(single).sources,
      })
    ).toEqual(single)
  })

  it('writes large projects in isolated requests and sends only the corresponding previous source on revision', async () => {
    const padding = '/* A long scene */\n'.repeat(1400)
    const files = [plan, `${first}\n${padding}`, `${last}\n${padding}`, audio]
    const program = await generateProject(
      request,
      async () => files.shift() ?? ''
    )
    expect(program.files?.scenes.join('').length).toBeGreaterThan(
      MAX_ANIMATION_CODE_LENGTH
    )
    const { sources } = animationProject(program)
    expect(sources.map((file) => file.path)).toEqual([
      'main.js',
      'project.json',
      'shared.js',
      'scenes/01.js',
      'scenes/02.js',
      'audio.js',
    ])
    const revisions = [plan, first, last, audio]
    const sent: string[] = []
    await generateProject(
      {
        ...request,
        instruction: 'Darken the sky',
        previous: {
          prompt: request.instruction,
          model: 'test',
          group: 'default',
          effort: 'high',
          program,
        },
      },
      async (payload) => {
        expect(payload).toMatchObject({
          model: 'test',
          group: 'default',
          reasoning_effort: 'high',
        })
        const text = payload.messages
          .map((message) => message.content)
          .join('\n')
        expect(text).toContain('Darken the sky')
        expect(text).toContain('createShared')
        sent.push(text)
        return revisions.shift() ?? ''
      }
    )
    expect(sent).toHaveLength(4)
    for (const [index, code] of [first, last, audio].entries()) {
      expect(sent.filter((text) => text.includes(code))).toEqual([
        sent[index + 1],
      ])
    }
  })

  it('omits the soundtrack request and audio module for a silent project', async () => {
    const files = [plan.replace('true', 'false'), first, last]
    const program = await generateProject(
      request,
      async () => files.shift() ?? ''
    )
    expect(program.files?.scenes).toEqual([first, last])
    expect(
      animationProject(program).sources.map((file) => file.path)
    ).not.toContain('audio.js')
  })

  it('repairs only the failing scene, keeping the original work and soundtrack intact', async () => {
    const replies = [plan, first, last, audio]
    const program = await generateProject(
      request,
      async () => replies.shift() ?? ''
    )
    const previous = {
      program,
      model: 'test',
      group: 'default',
      effort: 'high' as const,
      prompt: 'A sunrise',
    }
    const fixed = 'function renderScene(ctx){ctx.fillStyle="orange"}'
    const calls: string[] = []
    const replacement = await generateProject(
      {
        ...request,
        previous,
        instruction: 'Repair',
        repairScene: { index: 1, time: 2.25, errorType: 'ReferenceError' },
      },
      async (payload, file) => {
        calls.push(file?.filename ?? 'shared.js')
        expect(payload).not.toHaveProperty('repairScene')
        const prompt = payload.messages.at(-1)?.content
        expect(prompt).toContain(last)
        expect(prompt).toContain('ReferenceError')
        expect(prompt).not.toContain(first)
        expect(prompt).not.toContain(audio)
        return fixed
      }
    )
    expect(calls).toEqual(['scenes/02.js'])
    expect(replacement.files).toEqual({
      ...program.files,
      scenes: [first, fixed],
      audio,
    })
    expect(program.files?.scenes).toEqual([first, last])
  })

  it.each([
    'async function renderScene(){}',
    'function renderScene(){',
    'function renderFrame(){}',
    `function renderScene(){}${' '.repeat(MAX_ANIMATION_CODE_LENGTH)}// end`,
  ])(
    'stops at an invalid scene without requesting subsequent files',
    async (invalid) => {
      const files = [plan, invalid, last, audio]
      await expect(
        generateProject(request, async () => files.shift() ?? '')
      ).rejects.toThrow()
      expect(files).toEqual([last, audio])
    }
  )
})

it('corrects smooth calls in GLSL only, leaving JavaScript helpers and macros intact', () => {
  const source = [
    'function renderScene(ctx,t,w,h,shared){',
    'const v = shared.smooth(0,1,t)',
    'const frag = shared.glsl + `void main(){float v=smooth(0.,1.,t);}`',
    'const other = `#define smooth(x) x\\nvoid main(){float a=smooth(1.);}`',
    '}',
  ].join('\n')
  expect(parseAnimationModule(source, 'renderScene')).toBe(
    source.replace('v=smooth(', 'v=smoothstep(')
  )
})

it('matches a GLSL vector declaration to its constructor without changing scalar expressions', () => {
  const source = [
    'function renderScene(){',
    'const frag = `void main(){',
    '  float sway=vec2(sin(t*.7)*.03,cos(t*.55)*.025);',
    '  float x=vec2(1.,2.).x;',
    '  float f=vec3(1.)[0];',
    '}`',
    '}',
  ].join('\n')
  expect(parseAnimationModule(source, 'renderScene')).toBe(
    source.replace('float sway', 'vec2 sway')
  )
})
