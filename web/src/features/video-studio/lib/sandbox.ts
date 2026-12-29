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
  DEFAULT_VIDEO_SPEC,
  MAX_VIDEO_DIMENSION,
  MAX_VIDEO_DURATION_SECONDS,
  MAX_VIDEO_BLOB_BYTES,
  MAX_VIDEO_FPS,
  MAX_VIDEO_PIXEL_COUNT,
  MIN_VIDEO_DIMENSION,
  MIN_VIDEO_DURATION_SECONDS,
  MIN_VIDEO_FPS,
} from '../types'
import { synthesizeSoundtrack } from './soundtrack'

export const VIDEO_SANDBOX_DOCUMENT = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; worker-src blob:; connect-src 'none'; font-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{width:100%;height:100%;margin:0;overflow:hidden}
canvas{display:block;width:100%;height:100%;object-fit:contain}
</style>
</head>
<body>
<canvas id="surface" width="${DEFAULT_VIDEO_SPEC.width}" height="${DEFAULT_VIDEO_SPEC.height}"></canvas>
<script>
(() => {
  'use strict';

  const initialSpec = ${JSON.stringify(DEFAULT_VIDEO_SPEC)};
  let renderer = '2d';
  let wantsSound = false;
  let soundtrack = null;
  let audioContext = null;
  let source = null;
  let audioStartedAt = 0;
  let previewGain = null;
  let volume = 1;
  let operation = 0;
  let recordAudio = false;
  let exportPort = null;
  let width = initialSpec.width;
  let height = initialSpec.height;
  let duration = initialSpec.durationSeconds;
  let fps = initialSpec.fps;
  let frameCount = Math.max(1, Math.round(duration * fps));
  let frameInterval = 1000 / fps;
  const frameTimeoutMs = 1500;
  const svgDecodeTimeoutMs = 8000;
  let firstFrameTimeoutMs = 8000;
  const canvas = document.getElementById('surface');
  const context = canvas.getContext('2d', { alpha: false });
  let worker = null;
  let workerUrl = '';
  let currentCode = '';
  let libraries = {};
  let previewSpec = initialSpec;
  let compileId = 0;
  let nextRequestId = 0;
  let pendingFrame = null;
  let frameTimeout = 0;
  let previewRequest = 0;
  let previewStartedAt = null;
  let playing = true;
  let position = 0;
  let queuedSeek = null;
  let lastTimeUpdate = -1;
  let lastPreviewFrame = -1;
  let sceneStarts = [];
  let sceneLines = [];
  let checkTimes = [];
  let checkFailures = [];
  let activeScene = 0;
  let activeRenderId = 0;
  let renderFrameIndex = 0;
  let capturedFrameCount = 0;
  let recordingStartedAt = 0;
  let recorder = null;
  let mediaStream = null;
  let captureFrame = null;
  let recordingChunks = [];
  let recordingBytes = 0;
  let recordingFailed = false;
  let recordingTimer = 0;
  let disposed = false;

  function post(type, data) {
    parent.postMessage(Object.assign({ source: 'video-studio-sandbox', type }, data || {}), '*');
  }

  function isValidVideoSpec(spec) {
    return spec &&
      Number.isFinite(spec.durationSeconds) &&
      spec.durationSeconds >= ${MIN_VIDEO_DURATION_SECONDS} &&
      spec.durationSeconds <= ${MAX_VIDEO_DURATION_SECONDS} &&
      Math.round(spec.durationSeconds * 100) / 100 === spec.durationSeconds &&
      (!spec.renderer || spec.renderer === '2d' || spec.renderer === 'webgl2' || spec.renderer === 'svg') &&
      Number.isInteger(spec.fps) &&
      spec.fps >= ${MIN_VIDEO_FPS} &&
      spec.fps <= ${MAX_VIDEO_FPS} &&
      Number.isInteger(spec.width) &&
      Number.isInteger(spec.height) &&
      spec.width >= ${MIN_VIDEO_DIMENSION} &&
      spec.height >= ${MIN_VIDEO_DIMENSION} &&
      spec.width <= ${MAX_VIDEO_DIMENSION} &&
      spec.height <= ${MAX_VIDEO_DIMENSION} &&
      spec.width * spec.height <= ${MAX_VIDEO_PIXEL_COUNT};
  }

  function applyVideoSpec(spec, preserveSound = false) {
    renderer = spec.renderer || '2d';
    sceneStarts = (spec.scenes || []).map(scene => scene.start);
    activeScene = 0;
    wantsSound = spec.audio === true;
    if (!preserveSound) soundtrack = null;
    width = spec.width;
    height = spec.height;
    duration = spec.durationSeconds;
    fps = spec.fps;
    frameCount = Math.max(1, Math.round(duration * fps));
    frameInterval = 1000 / fps;
    canvas.width = width;
    canvas.height = height;
  }

  function stopSound() {
    ++operation;
    previewGain = null;
    if (source) {
      // Closing the context also cancels a source that hasn't started yet.
      source.disconnect();
      source = null;
    }
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
    }
  }

  async function openAudio() {
    const id = ++operation;
    try {
      if (!soundtrack) throw Error();
      const ctx = new AudioContext({sampleRate:48000});
      audioContext = ctx;
      if (ctx.state !== 'running') {
        let timer;
        try {
          await Promise.race([ctx.resume(), new Promise((_, reject) => {
            timer = setTimeout(reject, 3000);
          })]);
        } finally {
          clearTimeout(timer);
        }
      }
      if (id !== operation) return false;
      if (ctx.state !== 'running') throw Error();
      source = ctx.createBufferSource();
      source.buffer = soundtrack;
      return true;
    } catch {
      if (id !== operation) return false;
      stopSound();
      throw Error('audio-unavailable');
    }
  }

  async function previewSound(offset, audible) {
    stopSound();
    previewStartedAt = performance.now() - offset * 1000;
    if (playing && audible) {
      try {
        if (!await openAudio()) return;
        source.loop = true;
        previewGain = audioContext.createGain();
        previewGain.gain.value = volume;
        source.connect(previewGain).connect(audioContext.destination);
        audioStartedAt = audioContext.currentTime - offset;
        source.start(0, offset);
      } catch {
        stopSound();
        post('audio-error', {compileId});
        return;
      }
    }
    post('listening', {compileId, audible});
  }

  function stopPreviewLoop() {
    stopSound();
    queuedSeek = null;
    if (previewRequest) cancelAnimationFrame(previewRequest);
    previewRequest = 0;
  }

  function clearPendingFrame() {
    if (frameTimeout) clearTimeout(frameTimeout);
    frameTimeout = 0;
    pendingFrame = null;
  }

  function stopWorker() {
    clearPendingFrame();
    if (worker) worker.terminate();
    worker = null;
    if (workerUrl) URL.revokeObjectURL(workerUrl);
    workerUrl = '';
  }

  function cleanupRecording() {
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = 0;
    stopSound();
    if (exportPort) exportPort.close();
    exportPort = null;
    if (mediaStream) mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
    captureFrame = null;
    recorder = null;
    recordingChunks = [];
    recordingBytes = 0;
  }

  function reportRenderError(renderId, reason) {
    if (recordingFailed) return;
    recordingFailed = true;
    post('render-error', { renderId, reason });
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = 0;
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
        return;
      } catch {
        // A recorder that has already stopped still needs its tracks released.
      }
    }
    cleanupRecording();
    activeRenderId = 0;
    recordingFailed = false;
    startPreviewLoop();
  }

  function reportPreviewError(activeCompileId, reason, time, errorType, line, otherScenes) {
    stopPreviewLoop();
    stopWorker();
    post('preview-error', { compileId: activeCompileId, reason, time, errorType, line, otherScenes });
  }

  // Check cuts in a disposable worker. Never show test frames or let their
  // changes to shared state, the canvas or the audio clock affect playback.
  function advanceChecks(frame, failure) {
    let next = frame.frameIndex + 1;
    if (failure) {
      const index = sceneStarts.findLastIndex(start => start <= frame.time);
      checkFailures.push({ ...failure, index, time: frame.time });
      const end = sceneStarts[index + 1] ?? duration;
      while (next < checkTimes.length && checkTimes[next] < end) next++;
    }
    if (next < checkTimes.length) {
      requestWorkerFrame(checkTimes[next], 'check', next);
      return;
    }
    checkTimes = [];
    const [first, ...others] = checkFailures;
    if (first) {
      reportPreviewError(compileId, 'frame-failed', first.time, first.errorType, first.line, others.map(item => item.index));
      return;
    }
    createWorker(currentCode, compileId);
  }

  function schedulePreviewFrame() {
    if (!playing || disposed || !worker || activeRenderId || pendingFrame || previewRequest) return;
    previewRequest = requestAnimationFrame((now) => {
      previewRequest = 0;
      if (!playing || disposed || !worker || activeRenderId || pendingFrame) return;
      const elapsed = source ? audioContext.currentTime - audioStartedAt : (now - previewStartedAt)/1000;
      const time = Math.max(0, elapsed) % duration;
      // A high refresh rate display should not run the animation above its target FPS.
      const index = Math.floor(time * fps);
      if (index === lastPreviewFrame) {
        schedulePreviewFrame();
        return;
      }
      lastPreviewFrame = index;
      requestWorkerFrame(time, 'preview', 0);
    });
  }

  function startPreviewLoop() {
    if (disposed || activeRenderId || recordingFailed) return;
    if (previewSpec.width !== width || previewSpec.height !== height || previewSpec.fps !== fps) {
      stopWorker();
      applyVideoSpec(previewSpec, true);
    }
    if (!worker && currentCode) {
      createWorker(currentCode, compileId);
      return;
    }
    if (!worker) return;
    playing = true;
    position = 0;
    lastPreviewFrame = -1;
    lastTimeUpdate = -1;
    previewStartedAt = performance.now();
    post('preview-ready', {compileId, audio: !!soundtrack});
    schedulePreviewFrame();
  }

  function armFrameTimeout(id, timeoutMs) {
    if (frameTimeout) clearTimeout(frameTimeout);
    frameTimeout = window.setTimeout(() => {
      if (!pendingFrame || pendingFrame.id !== id) return;
      const failedFrame = pendingFrame;
      clearPendingFrame();
      stopWorker();
      if (failedFrame.mode === 'render') {
        reportRenderError(failedFrame.renderId, 'frame-timeout');
      } else {
        reportPreviewError(compileId, 'frame-timeout', failedFrame.time);
      }
    }, timeoutMs);
  }

  function requestWorkerFrame(time, mode, frameIndex, renderId) {
    if (!worker) return;
    const id = ++nextRequestId;
    pendingFrame = { id, mode, frameIndex, renderId, time };
    const initial = previewStartedAt === null && (mode !== 'check' || frameIndex === 0);
    armFrameTimeout(id, initial ? firstFrameTimeoutMs : frameTimeoutMs);
    try {
      worker.postMessage({ id, time, width, height });
    } catch {
      clearPendingFrame();
      if (mode === 'render') reportRenderError(renderId, 'worker-failed');
      else reportPreviewError(compileId, 'worker-failed');
    }
  }

  function requestRenderFrame(frameIndex) {
    if (
      !activeRenderId ||
      recordingFailed ||
      pendingFrame ||
      frameIndex <= renderFrameIndex ||
      frameIndex >= frameCount
    ) {
      return;
    }
    renderFrameIndex = frameIndex;
    requestWorkerFrame(
      frameIndex / fps,
      'render',
      frameIndex,
      activeRenderId
    );
  }

  function scheduleCaptureTick() {
    // Keep the output clock on the requested timeline even when drawing falls behind.
    if (
      !activeRenderId ||
      recordingFailed ||
      !recorder ||
      recorder.state !== 'recording'
    ) {
      return;
    }
    const elapsed = performance.now() - recordingStartedAt;
    const endDelay = duration * 1000 - elapsed;
    if (endDelay <= 0) {
      recorder.stop();
      return;
    }
    const nextFrameDelay =
      capturedFrameCount < frameCount
        ? capturedFrameCount * frameInterval - elapsed
        : endDelay;
    recordingTimer = window.setTimeout(() => {
      recordingTimer = 0;
      if (
        !activeRenderId ||
        recordingFailed ||
        !recorder ||
        recorder.state !== 'recording'
      ) {
        return;
      }
      const currentElapsed = performance.now() - recordingStartedAt;
      if (currentElapsed >= duration * 1000) {
        recorder.stop();
        return;
      }
      const frameIndex = Math.min(
        frameCount - 1,
        Math.floor(currentElapsed / frameInterval)
      );
      if (frameIndex >= capturedFrameCount) {
        capturedFrameCount = frameIndex + 1;
        post('render-progress', {
          renderId: activeRenderId,
          progress: Math.floor((capturedFrameCount / frameCount) * 100),
        });
        requestRenderFrame(frameIndex);
      }
      scheduleCaptureTick();
    }, Math.max(0, Math.min(nextFrameDelay, endDelay)));
  }

  function finishWorkerFrame(message) {
    if (!pendingFrame || message.id !== pendingFrame.id) {
      if (message.bitmap && typeof message.bitmap.close === 'function') message.bitmap.close();
      return;
    }

    const currentFrame = pendingFrame;
    clearPendingFrame();
    if (currentFrame.mode === 'render' && previewStartedAt === null) previewStartedAt = performance.now();
    if (!(message.bitmap instanceof ImageBitmap)) {
      if (currentFrame.mode === 'render') reportRenderError(currentFrame.renderId, 'worker-failed');
      else reportPreviewError(compileId, 'worker-failed');
      return;
    }

    if (currentFrame.mode === 'check') {
      message.bitmap.close();
      advanceChecks(currentFrame);
      return;
    }

    // Coalesce scrubs so a slow worker only draws the most recent target.
    if (currentFrame.mode === 'preview' && queuedSeek !== null) {
      message.bitmap.close();
      requestWorkerFrame(queuedSeek, 'preview', 0);
      queuedSeek = null;
      return;
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(message.bitmap, 0, 0, width, height);
    // Use the displayed frame as the clock. Keep UI updates off the hot path.
    position = currentFrame.time;
    if (position < lastTimeUpdate || position - lastTimeUpdate >= 0.1 || (!playing && currentFrame.mode === 'preview')) {
      lastTimeUpdate = position;
      post('playback-time', {compileId, time: position});
    }
    if (sceneStarts.length) {
      let index = sceneStarts.length - 1;
      while (index > 0 && currentFrame.time < sceneStarts[index]) index--;
      if (sceneStarts[index] !== activeScene) {
        activeScene = sceneStarts[index];
        post('scene-change', { compileId, start: activeScene });
      }
    }
    if (exportPort && currentFrame.mode === 'render') {
      const bitmap = message.bitmap;
      const channels = [];
      if (recordAudio && currentFrame.frameIndex === 0) {
        channels.push(soundtrack.getChannelData(0).slice(), soundtrack.getChannelData(1).slice());
      }
      exportPort.postMessage({bitmap,channels}, [bitmap, ...channels.map(channel=>channel.buffer)]);
      return;
    }
    message.bitmap.close();

    if (workerUrl) {
      URL.revokeObjectURL(workerUrl);
      workerUrl = '';
    }

    if (currentFrame.mode === 'preview') {
      if (previewStartedAt === null) {
        previewStartedAt = performance.now();
        post('preview-ready', { compileId, audio: !!soundtrack });
      }
      schedulePreviewFrame();
      return;
    }

    if (!activeRenderId || currentFrame.renderId !== activeRenderId) return;
    if (currentFrame.frameIndex === 0 && recorder && recorder.state === 'inactive') {
      try {
        recorder.start(250);
        recordingStartedAt = performance.now();
        if (source) source.start();
        capturedFrameCount = 1;
        post('render-started', { renderId: activeRenderId });
        scheduleCaptureTick();
      } catch {
        reportRenderError(activeRenderId, 'recording-failed');
        return;
      }
    }
    if (captureFrame) captureFrame();
  }

  // SVG is decoded in image mode only. Never mount model markup in a DOM.
  async function drawSvg(message) {
    if (!pendingFrame || message.id !== pendingFrame.id || pendingFrame.decoding) return;
    pendingFrame.decoding = true;
    try {
      const body = message.svg;
      if (typeof body !== 'string' || body.length > 524288 || !body.trimStart().startsWith('<') ||
          /<\\s*(?:script|foreignObject|image|iframe|animate\\w*|set|style|!|\\?)|\\son\\w+\\s*=|(?:href|src)\\s*=\\s*["'](?!#)/i.test(body)) throw Error();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">' + body + '</svg>';
      const img = new Image();
      // Rasterizing filters can exceed the worker budget on software GPUs.
      // Give the browser its own deadline once the worker has returned.
      armFrameTimeout(message.id, svgDecodeTimeoutMs);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      if (!pendingFrame || message.id !== pendingFrame.id) return;
      finishWorkerFrame({ id: message.id, bitmap: await createImageBitmap(img) });
    } catch {
      if (!pendingFrame || message.id !== pendingFrame.id) return;
      const failedFrame = pendingFrame;
      clearPendingFrame();
      if (failedFrame.mode === 'render') reportRenderError(failedFrame.renderId, 'frame-failed');
      else if (failedFrame.mode === 'check') advanceChecks(failedFrame, {});
      else reportPreviewError(compileId, 'frame-failed', failedFrame.time);
    }
  }

  function createWorker(code, requestedCompileId, exporting = false) {
    stopWorker();
    currentCode = code;
    previewStartedAt = null;
    playing = true;
    position = 0;
    lastTimeUpdate = -1;
    lastPreviewFrame = -1;
    const bootstrap = [];
    // Generated modules can use either a lexical binding or globalThis/self.
    // Install aliases only inside this project's isolated worker.
    if (libraries.three) {
      bootstrap.push('const THREE = (() => { const exports = {};', libraries.three, 'return exports; })();', 'globalThis.THREE = THREE;');
    }
    if (libraries.gsap) {
      bootstrap.push('const gsap = (() => { const exports = {}, module = {exports};', libraries.gsap,
        'exports.gsap.ticker.remove(exports.gsap.updateRoot); exports.gsap.ticker.sleep(); return exports.gsap; })();', 'globalThis.gsap = gsap;');
    }
    const preamble = [
      "'use strict';",
      ...bootstrap,
      'const program = (() => {',
    ];
    let lineOffset;
    const checking = !exporting && checkTimes.length > 0;
    const workerSource = [
      ...preamble,
      ...(Array.isArray(code) ? code : [code]),
      'return {renderFrame, compose: typeof composeAudio === "function" ? composeAudio : null};',
      '})();',
      'const synthesize = ' + ${JSON.stringify(synthesizeSoundtrack.toString())} + ';',
      'let needsAudio = ' + (!checking && wantsSound && !soundtrack) + ';',
      'const duration = ' + duration + ';',
      'const kind = ' + JSON.stringify(renderer) + ';',
      'const width = ' + width + ';',
      'const height = ' + height + ';',
      'const canvas = kind === "svg" ? null : new OffscreenCanvas(width, height);',
      'const context = canvas && canvas.getContext(kind, { alpha: false, preserveDrawingBuffer: true });',
      'self.onmessage = (event) => {',
      '  const data = event.data;',
      '  if (!data || !Number.isInteger(data.id) || !Number.isFinite(data.time)) return;',
      '  try {',
      '    if (!context && kind !== "svg") { self.postMessage({type:"error",id:data.id,graphics:true}); return; }',
      '    if (needsAudio) {',
      '      needsAudio = false;',
      '      try {',
      '        const [left,right] = synthesize(program.compose, duration);',
      '        self.postMessage({type:"audio",id:data.id,left,right},[left.buffer,right.buffer]);',
      '      } catch { self.postMessage({type:"audio-error",id:data.id}); }',
      '    }',
      '    let output;',
      '    if (kind === "2d") {',
      '      context.clearRect(0,0,width,height);',
      '      context.beginPath();',
      '      context.save();',
      '      try { output = program.renderFrame(context,data.time,width,height); } finally { context.restore(); }',
      '    } else {',
      '      output = program.renderFrame(context,data.time,width,height);',
      '      if (kind === "webgl2" && context.isContextLost()) { self.postMessage({type:"error",id:data.id,graphics:true}); return; }',
      '    }',
      // A separately generated scene can return SVG instead of drawing into
      // the project canvas. Decode just this frame without switching contexts.
      '    if (kind === "svg" || (typeof output === "string" && output.trimStart().startsWith("<"))) {',
      '      self.postMessage({type:"svg", id:data.id, svg:output}); return;',
      '    }',
      '    const bitmap = canvas.transferToImageBitmap();',
      '    self.postMessage({ type: "frame", id: data.id, bitmap }, [bitmap]);',
      '  } catch (error) {',
      '    const errorType = error instanceof ReferenceError ? "ReferenceError" : error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError" : undefined;',
      // Never send exception text or arbitrary stack strings out of the worker.
      '    const lines = [];',
      '    try {',
      '      for (const row of error.stack.slice(0,4096).split(String.fromCharCode(10))) {',
      '        const hit = row.match(/blob:[^\\\\s)]+?:(\\\\d+):[0-9]+[)]?$/);',
      '        if (hit) lines.push(Number(hit[1]));',
      '      }',
      '    } catch {}',
      '    self.postMessage({ type: "error", id: data.id, errorType, lines });',
      '  }',
      '};',
    ].flatMap(line => [line, String.fromCharCode(10)]);

    try {
      workerUrl = URL.createObjectURL(
        new Blob(workerSource, { type: 'text/javascript' })
      );
      worker = new Worker(workerUrl);
    } catch {
      stopWorker();
      post('preview-error', { compileId: requestedCompileId, reason: 'sandbox-unavailable' });
      return;
    }

    worker.onmessage = (event) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'audio' && wantsSound && !soundtrack && previewStartedAt === null && pendingFrame && message.id === pendingFrame.id) {
        const samples = Math.round(duration*48000);
        try {
          const buffer = new AudioBuffer({numberOfChannels:2,length:samples,sampleRate:48000});
          for (const [i, channel] of [message.left,message.right].entries()) {
            if (!(channel instanceof Float32Array) || channel.length !== samples) throw Error();
            buffer.copyToChannel(channel,i);
          }
          soundtrack = buffer;
        } catch {
          post('audio-error',{compileId});
        }
        return;
      }
      if (message.type === 'svg') {
        drawSvg(message);
        return;
      }
      if (message.type === 'frame') {
        finishWorkerFrame(message);
        return;
      }
      if (message.type === 'error' && pendingFrame && message.id === pendingFrame.id) {
        const failedFrame = pendingFrame;
        clearPendingFrame();
        if (failedFrame.mode === 'render') reportRenderError(failedFrame.renderId, 'frame-failed');
        else if (message.graphics === true) reportPreviewError(requestedCompileId, 'graphics-unavailable');
        else {
          const category = ['ReferenceError', 'TypeError', 'RangeError'].includes(message.errorType) ? message.errorType : undefined;
          const index = sceneStarts.findLastIndex(start => start <= failedFrame.time);
          const range = sceneLines[index];
          let line;
          if (range && Array.isArray(message.lines)) {
            lineOffset ??= preamble.join('\\n').split(/\\r\\n|[\\r\\n\\u2028\\u2029]/).length;
            const hit = message.lines.slice(0, 12).find(n =>
              Number.isSafeInteger(n) && n - lineOffset >= range.first && n - lineOffset <= range.last);
            if (hit) line = hit - lineOffset - range.first + 1;
          }
          if (failedFrame.mode === 'check') advanceChecks(failedFrame, { errorType:category, line });
          else reportPreviewError(requestedCompileId, 'frame-failed', failedFrame.time, category, line);
        }
      }
    };
    worker.onerror = () => {
      const failedFrame = pendingFrame;
      clearPendingFrame();
      stopWorker();
      if (failedFrame && failedFrame.mode === 'render') {
        reportRenderError(failedFrame.renderId, 'worker-failed');
      } else {
        reportPreviewError(requestedCompileId, 'compile-failed');
      }
    };

    compileId = requestedCompileId;
    if (exporting) return;
    if (checking) requestWorkerFrame(checkTimes[0], 'check', 0);
    else requestWorkerFrame(0, 'preview', 0);
  }

  function stopActiveRecorder() {
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = 0;
    recordingFailed = true;
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        cleanupRecording();
      }
      return;
    }
    cleanupRecording();
  }

  async function startRecording(renderId, audio, port, videoBitsPerSecond) {
    if (!worker || !context || activeRenderId) {
      post('render-error', { renderId, reason: 'preview-unavailable' });
      return;
    }
    if (!port && (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined')) {
      post('render-error', { renderId, reason: 'recording-unsupported' });
      return;
    }

    stopPreviewLoop();
    if (pendingFrame && pendingFrame.mode === 'preview') clearPendingFrame();
    activeRenderId = renderId;
    renderFrameIndex = -1;
    capturedFrameCount = 0;
    recordingFailed = false;
    recordingChunks = [];

    recordAudio = audio;
    if (port) {
      exportPort = port;
      if (audio && !soundtrack) {
        reportRenderError(renderId, 'audio-unavailable');
        return;
      }
      port.onmessage = (event) => {
        if (exportPort !== port || !Number.isInteger(event.data)) return;
        requestRenderFrame(event.data);
      };
      return;
    }
    if (recordAudio) {
      try {
        if (!await openAudio()) return;
      } catch {
        reportRenderError(renderId, 'audio-unavailable');
        return;
      }
    }
    const mimeTypes = recordAudio ? [
      'video/mp4;codecs="avc1.42001F,mp4a.40.2"',
      'video/mp4;codecs="avc1.42001F,opus"',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/mp4',
      'video/webm',
    ] : [
      'video/mp4;codecs="avc1.42E01E"',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeTypes.find((candidate) => MediaRecorder.isTypeSupported(candidate));

    try {
      mediaStream = canvas.captureStream(0);
      const track = mediaStream.getVideoTracks()[0];
      if (track && typeof track.requestFrame === 'function') {
        captureFrame = () => track.requestFrame();
      } else {
        mediaStream.getTracks().forEach((item) => item.stop());
        mediaStream = canvas.captureStream(fps);
        captureFrame = null;
      }

      if (recordAudio) {
        const mix = audioContext.createMediaStreamDestination();
        source.connect(mix);
        const [audioTrack] = mix.stream.getAudioTracks();
        if (!audioTrack || audioTrack.readyState !== 'live') throw Error('audio-unavailable');
        mediaStream.addTrack(audioTrack);
      }
      const recorderOptions = { videoBitsPerSecond };
      if (recordAudio) recorderOptions.audioBitsPerSecond = 160000;
      if (mimeType) recorderOptions.mimeType = mimeType;
      recorder = new MediaRecorder(mediaStream, recorderOptions);
      recorder.addEventListener('dataavailable', (event) => {
        if (recordingFailed || !event.data || event.data.size === 0) return;
        if (recordingBytes + event.data.size > ${MAX_VIDEO_BLOB_BYTES}) {
          reportRenderError(renderId, 'output-too-large');
          return;
        }
        recordingChunks.push(event.data);
        recordingBytes += event.data.size;
      });
      recorder.addEventListener('error', () => {
        reportRenderError(renderId, 'recording-failed');
      });
      recorder.addEventListener('stop', () => {
        const completedRecorder = recorder;
        const blobType = completedRecorder && completedRecorder.mimeType;
        const chunks = recordingChunks;
        const failed = recordingFailed;
        cleanupRecording();
        activeRenderId = 0;
        recordingFailed = false;

        if (!failed && chunks.length > 0) {
          const blob = new Blob(chunks, { type: blobType || 'video/webm' });
          if (blob.size > 0) post('render-complete', { renderId, blob, audio:recordAudio });
          else post('render-error', { renderId, reason: 'empty-output' });
        } else if (!failed) {
          post('render-error', { renderId, reason: 'empty-output' });
        }
        startPreviewLoop();
      });
      requestRenderFrame(0);
    } catch {
      cleanupRecording();
      activeRenderId = 0;
      post('render-error', { renderId, reason: 'recording-unsupported' });
      startPreviewLoop();
      return;
    }

  }

  function handleParentMessage(event) {
    if (event.source !== parent || !event.data || event.data.source !== 'video-studio') return;
    const message = event.data;
    if (message.type === 'compile' && (typeof message.code === 'string' || Array.isArray(message.code)) && Number.isInteger(message.compileId)) {
      if (!isValidVideoSpec(message.spec)) {
        post('preview-error', { compileId: message.compileId, reason: 'invalid-video-spec' });
        return;
      }
      stopPreviewLoop();
      if (activeRenderId) stopActiveRecorder();
      activeRenderId = 0;
      // Scored projects also synthesize the entire stereo track before frame one.
      firstFrameTimeoutMs = message.spec.audio === true ? 20000 : 8000;
      libraries = message.libraries || {};
      previewSpec = message.spec;
      applyVideoSpec(previewSpec);
      compileId = message.compileId;
      const samplePort = event.ports[0];
      sceneLines = message.sceneLines || [];
      checkFailures = [];
      checkTimes = samplePort ? [] : (message.checkTimes || []);
      if (!samplePort) post('compile-started', { compileId });
      createWorker(message.code, message.compileId, !!samplePort);
      if (samplePort) startRecording(1, false, samplePort, 0);
      return;
    }
    if (message.type === 'volume' && message.compileId === compileId && Number.isFinite(message.volume)) {
      volume = Math.max(0, Math.min(1, message.volume));
      if (previewGain) previewGain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.01);
      return;
    }
    if (message.type === 'preview' && message.compileId === compileId && !activeRenderId && worker && previewStartedAt !== null) {
      playing = message.playing !== false;
      const seek = Number.isFinite(message.offset) && message.offset >= 0 && message.offset <= duration;
      if (seek) {
        position = Math.min(message.offset, (frameCount - 1) / fps);
        lastPreviewFrame = -1;
        lastTimeUpdate = -1;
        if (pendingFrame) queuedSeek = position;
        else requestWorkerFrame(position, 'preview', 0);
      } else if (!playing) {
        post('playback-time', {compileId, time: position});
      }
      previewSound(position, message.audible === true);
      schedulePreviewFrame();
      return;
    }
    if (message.type === 'render' && message.compileId === compileId && Number.isInteger(message.renderId)) {
      if (activeRenderId) return;
      const target = message.spec || previewSpec;
      if (!isValidVideoSpec(target) || target.durationSeconds !== duration ||
          (target.renderer || '2d') !== renderer) {
        post('render-error', {renderId: message.renderId, reason:'invalid-video-spec'});
        return;
      }
      if (width !== target.width || height !== target.height || fps !== target.fps) {
        stopPreviewLoop();
        applyVideoSpec(target, true);
        createWorker(currentCode, compileId, true);
      }
      startRecording(message.renderId, message.audio === true, event.ports[0], message.bitrate);
      return;
    }
    if (message.type === 'cancel-export' && message.renderId === activeRenderId && exportPort) {
      clearPendingFrame();
      cleanupRecording();
      activeRenderId = 0;
      startPreviewLoop();
      return;
    }
    if (message.type === 'dispose') {
      disposed = true;
      stopPreviewLoop();
      stopWorker();
      stopActiveRecorder();
    }
  }

  if (!context || typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') {
    post('unsupported', { reason: 'sandbox-unavailable' });
  } else {
    window.addEventListener('message', handleParentMessage);
    post('ready');
  }
})()
</script>
</body>
</html>`
