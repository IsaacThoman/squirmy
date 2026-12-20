import { VISUALIZER_SHADERS_ES300, VISUALIZER_VERTEX_ES300, type VisualizerShaderKey } from './generated/shaders.js'
import { getVisualizerMode } from './modes.js'
import { defaultVisualizerPalette, paletteToFloatArray } from './palette.js'
import {
  HISTORY_ROWS,
  SPECTRUM_BINS,
  UNIFORM_FLOAT_COUNT,
  WAVEFORM_SAMPLES,
  type VisualizerBeatState,
  type VisualizerFrame,
  type VisualizerModeId,
  type VisualizerPalette,
} from './types.js'

export interface VisualizerRenderParams {
  readonly mode: VisualizerModeId
  readonly timeSec: number
  readonly dtSec: number
  readonly playing: boolean
  readonly reducedMotion: boolean
  readonly overlayDim: number
  readonly ambient: boolean
  readonly lightMode: boolean
  readonly quality: number
  readonly frame: VisualizerFrame
  readonly beat: VisualizerBeatState
  readonly palette: VisualizerPalette
}

interface CompiledProgram {
  program: WebGLProgram
  audioLoc: WebGLUniformLocation | null
  prevLoc: WebGLUniformLocation | null
  historyLoc: WebGLUniformLocation | null
  coverLoc: WebGLUniformLocation | null
}

function clampByte(v: number): number {
  const n = Math.round(v * 255)
  return n < 0 ? 0 : n > 255 ? 255 : n
}

function createShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Unable to allocate WebGL2 shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown shader compile error'
    gl.deleteShader(shader)
    throw new Error(info)
  }
  return shader
}

function createProgram(gl: WebGL2RenderingContext, vert: WebGLShader, fragSource: string): CompiledProgram {
  const frag = createShader(gl, gl.FRAGMENT_SHADER, fragSource)
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(frag)
    throw new Error('Unable to allocate WebGL2 program')
  }
  gl.attachShader(program, vert)
  gl.attachShader(program, frag)
  gl.linkProgram(program)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || 'Unknown shader link error'
    gl.deleteProgram(program)
    throw new Error(info)
  }
  const blockIndex = gl.getUniformBlockIndex(program, 'Uniforms')
  if (blockIndex !== gl.INVALID_INDEX) {
    gl.uniformBlockBinding(program, blockIndex, 0)
  }
  return {
    program,
    audioLoc: gl.getUniformLocation(program, 'uAudioTex'),
    prevLoc: gl.getUniformLocation(program, 'uPrevTex'),
    historyLoc: gl.getUniformLocation(program, 'uHistoryTex'),
    coverLoc: gl.getUniformLocation(program, 'uCoverTex'),
  }
}

function configureTexture(gl: WebGL2RenderingContext, tex: WebGLTexture, wrap = gl.CLAMP_TO_EDGE): void {
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
}

/**
 * Lean, CSP-safe WebGL2 fullscreen-triangle renderer with ping-pong feedback FBOs,
 * 128×4 audio texture, 64×64 rolling spectrogram history texture, and album cover texture.
 */
export class WebGL2VisualizerRenderer {
  private readonly gl: WebGL2RenderingContext
  private readonly vertShader: WebGLShader
  private readonly vao: WebGLVertexArrayObject | null
  private readonly ubo: WebGLBuffer
  private readonly uniforms = new Float32Array(UNIFORM_FLOAT_COUNT)
  private readonly programs = new Map<VisualizerShaderKey, CompiledProgram>()

  private readonly audioTex: WebGLTexture
  private readonly audioData = new Uint8Array(WAVEFORM_SAMPLES * 4 * 4)
  private readonly historyTex: WebGLTexture
  private readonly historyData = new Uint8Array(SPECTRUM_BINS * HISTORY_ROWS * 4)
  private readonly coverTex: WebGLTexture
  private hasCover = false

  private pingTextures: [WebGLTexture, WebGLTexture] | null = null
  private pingFbos: [WebGLFramebuffer, WebGLFramebuffer] | null = null
  private pingWidth = 0
  private pingHeight = 0
  private pingIndex = 0
  private lastMode: VisualizerModeId | null = null
  private historyAccumSec = 0
  private disposed = false

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    })
    if (!gl) throw new Error('WebGL2 unavailable')
    this.gl = gl
    this.vao = gl.createVertexArray()
    this.vertShader = createShader(gl, gl.VERTEX_SHADER, VISUALIZER_VERTEX_ES300)

    const ubo = gl.createBuffer()
    if (!ubo) throw new Error('Unable to create UBO')
    this.ubo = ubo
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
    gl.bufferData(gl.UNIFORM_BUFFER, this.uniforms.byteLength, gl.DYNAMIC_DRAW)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo)

    this.audioTex = gl.createTexture()!
    configureTexture(gl, this.audioTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, WAVEFORM_SAMPLES, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.audioData)

    this.historyTex = gl.createTexture()!
    configureTexture(gl, this.historyTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SPECTRUM_BINS, HISTORY_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.historyData)

    this.coverTex = gl.createTexture()!
    configureTexture(gl, this.coverTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([16, 16, 20, 255]))
  }

  /** Uploads album artwork (HTMLImageElement, HTMLCanvasElement, ImageBitmap, or decoded ThumbHash ImageData). */
  setCoverImage(source: TexImageSource | { rgba: Uint8Array | Uint8ClampedArray; width: number; height: number } | null): void {
    if (this.disposed) return
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.coverTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    if (!source) {
      this.hasCover = false
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([16, 16, 20, 255]))
      return
    }
    if ('rgba' in source) {
      const bytes =
        source.rgba instanceof Uint8Array
          ? source.rgba
          : new Uint8Array(source.rgba.buffer, source.rgba.byteOffset, source.rgba.byteLength)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    }
    this.hasCover = true
  }

  resetHistory(): void {
    this.historyData.fill(0)
    this.clearPingPong()
  }

  render(width: number, height: number, dpr: number, params: VisualizerRenderParams): void {
    if (this.disposed) return
    const gl = this.gl
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))

    if (gl.canvas.width !== w || gl.canvas.height !== h) {
      gl.canvas.width = w
      gl.canvas.height = h
    }

    const modeInfo = getVisualizerMode(params.mode)
    if (this.lastMode !== params.mode) {
      if (modeInfo.usesFeedback) this.clearPingPong()
      this.lastMode = params.mode
    }

    this.uploadAudioTexture(params.frame)
    if (modeInfo.usesHistory) {
      this.pushHistoryRow(params.frame, params.dtSec, params.playing)
    }
    this.uploadUniforms(w, h, dpr, params)

    gl.bindVertexArray(this.vao)

    if (modeInfo.usesFeedback) {
      this.ensurePingPong(w, h)
      const readIdx = this.pingIndex
      const writeIdx = 1 - this.pingIndex
      const passKey: VisualizerShaderKey =
        params.mode === 'feedback-warp' ? 'feedbackWarpPass' : 'studioScopePass'
      const displayKey: VisualizerShaderKey =
        params.mode === 'feedback-warp' ? 'feedbackWarpDisplay' : 'studioScopeDisplay'

      // Pass 0: render into write FBO sampling read texture
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingFbos![writeIdx]!)
      gl.viewport(0, 0, this.pingWidth, this.pingHeight)
      this.drawShader(passKey, this.pingTextures![readIdx]!)

      // Pass 1: composite to screen sampling newly written FBO texture
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, w, h)
      this.drawShader(displayKey, this.pingTextures![writeIdx]!)
      this.pingIndex = writeIdx
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, w, h)
      this.drawShader(shaderKeyForSinglePass(params.mode), null)
    }

    gl.bindVertexArray(null)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    for (const p of this.programs.values()) gl.deleteProgram(p.program)
    this.programs.clear()
    gl.deleteShader(this.vertShader)
    gl.deleteBuffer(this.ubo)
    gl.deleteTexture(this.audioTex)
    gl.deleteTexture(this.historyTex)
    gl.deleteTexture(this.coverTex)
    if (this.pingTextures) {
      gl.deleteTexture(this.pingTextures[0])
      gl.deleteTexture(this.pingTextures[1])
      this.pingTextures = null
    }
    if (this.pingFbos) {
      gl.deleteFramebuffer(this.pingFbos[0])
      gl.deleteFramebuffer(this.pingFbos[1])
      this.pingFbos = null
    }
    if (this.vao) gl.deleteVertexArray(this.vao)
  }

  private getProgram(key: VisualizerShaderKey): CompiledProgram {
    let compiled = this.programs.get(key)
    if (!compiled) {
      compiled = createProgram(this.gl, this.vertShader, VISUALIZER_SHADERS_ES300[key])
      this.programs.set(key, compiled)
    }
    return compiled
  }

  private drawShader(key: VisualizerShaderKey, prevTex: WebGLTexture | null): void {
    const gl = this.gl
    const compiled = this.getProgram(key)
    gl.useProgram(compiled.program)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.audioTex)
    if (compiled.audioLoc) gl.uniform1i(compiled.audioLoc, 0)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, prevTex ?? this.coverTex)
    if (compiled.prevLoc) gl.uniform1i(compiled.prevLoc, 1)

    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.historyTex)
    if (compiled.historyLoc) gl.uniform1i(compiled.historyLoc, 2)

    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, this.coverTex)
    if (compiled.coverLoc) gl.uniform1i(compiled.coverLoc, 3)

    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  private ensurePingPong(w: number, h: number): void {
    const targetW = Math.max(1, Math.min(w, 1920))
    const targetH = Math.max(1, Math.min(h, 1080))
    if (this.pingTextures && this.pingWidth === targetW && this.pingHeight === targetH) return

    const gl = this.gl
    if (this.pingTextures) {
      gl.deleteTexture(this.pingTextures[0])
      gl.deleteTexture(this.pingTextures[1])
    }
    if (this.pingFbos) {
      gl.deleteFramebuffer(this.pingFbos[0])
      gl.deleteFramebuffer(this.pingFbos[1])
    }

    const makePair = (): [WebGLTexture, WebGLFramebuffer] => {
      const tex = gl.createTexture()!
      configureTexture(gl, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, targetW, targetH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return [tex, fbo]
    }

    const [t0, f0] = makePair()
    const [t1, f1] = makePair()
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.pingTextures = [t0, t1]
    this.pingFbos = [f0, f1]
    this.pingWidth = targetW
    this.pingHeight = targetH
    this.pingIndex = 0
  }

  private clearPingPong(): void {
    if (!this.pingFbos) return
    const gl = this.gl
    for (const fbo of this.pingFbos) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private uploadAudioTexture(frame: VisualizerFrame): void {
    const data = this.audioData
    // Row 0: spectrum (.r) & peaks (.g), upsampled smoothly to 128 texels
    for (let x = 0; x < WAVEFORM_SAMPLES; x++) {
      const pos = (x / (WAVEFORM_SAMPLES - 1)) * (SPECTRUM_BINS - 1)
      const i0 = Math.floor(pos)
      const i1 = Math.min(SPECTRUM_BINS - 1, i0 + 1)
      const frac = pos - i0
      const spec = frame.spectrum[i0]! * (1 - frac) + frame.spectrum[i1]! * frac
      const peak = frame.peaks[i0]! * (1 - frac) + frame.peaks[i1]! * frac
      const prev = frame.prevSpectrum[i0]! * (1 - frac) + frame.prevSpectrum[i1]! * frac
      const smooth = frame.smoothSpectrum[i0]! * (1 - frac) + frame.smoothSpectrum[i1]! * frac

      const r0 = x * 4
      data[r0] = clampByte(spec)
      data[r0 + 1] = clampByte(peak)
      data[r0 + 2] = 0
      data[r0 + 3] = 255

      const r1 = (WAVEFORM_SAMPLES + x) * 4
      data[r1] = clampByte(frame.waveformL[x]! * 0.5 + 0.5)
      data[r1 + 1] = clampByte(frame.waveformR[x]! * 0.5 + 0.5)
      data[r1 + 2] = 0
      data[r1 + 3] = 255

      const r2 = (WAVEFORM_SAMPLES * 2 + x) * 4
      data[r2] = clampByte(prev)
      data[r2 + 1] = 0
      data[r2 + 2] = 0
      data[r2 + 3] = 255

      const r3 = (WAVEFORM_SAMPLES * 3 + x) * 4
      data[r3] = clampByte(smooth)
      data[r3 + 1] = 0
      data[r3 + 2] = 0
      data[r3 + 3] = 255
    }

    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.audioTex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVEFORM_SAMPLES, 4, gl.RGBA, gl.UNSIGNED_BYTE, data)
  }

  private pushHistoryRow(frame: VisualizerFrame, dtSec: number, playing: boolean): void {
    // Advance spectrogram terrain at ~30 rows/sec so ridges scroll steadily regardless of 60/120 Hz display.
    this.historyAccumSec += Math.min(Math.max(dtSec, 0), 0.1) * (playing ? 1 : 0.25)
    if (this.historyAccumSec < 1 / 32) return
    this.historyAccumSec %= 1 / 32

    const rowBytes = SPECTRUM_BINS * 4
    this.historyData.copyWithin(rowBytes, 0, rowBytes * (HISTORY_ROWS - 1))
    for (let x = 0; x < SPECTRUM_BINS; x++) {
      const val = clampByte(frame.spectrum[x]!)
      const off = x * 4
      this.historyData[off] = val
      this.historyData[off + 1] = clampByte(frame.smoothSpectrum[x]!)
      this.historyData[off + 2] = 0
      this.historyData[off + 3] = 255
    }

    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.historyTex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SPECTRUM_BINS, HISTORY_ROWS, gl.RGBA, gl.UNSIGNED_BYTE, this.historyData)
  }

  private uploadUniforms(w: number, h: number, dpr: number, p: VisualizerRenderParams): void {
    const u = this.uniforms
    const pal = p.palette ?? defaultVisualizerPalette()
    u[0] = w
    u[1] = h
    u[2] = dpr
    u[3] = w / Math.max(h, 1)

    u[4] = p.timeSec
    u[5] = p.dtSec
    u[6] = p.playing ? 1 : 0
    u[7] = p.reducedMotion ? 1 : 0

    u[8] = p.frame.subBass
    u[9] = p.frame.bass
    u[10] = p.frame.mid
    u[11] = p.frame.high

    u[12] = p.frame.vocal
    u[13] = p.frame.energy
    u[14] = p.frame.onset
    u[15] = p.frame.centroid

    u[16] = p.frame.stereoWidth
    u[17] = p.frame.rmsL
    u[18] = p.frame.rmsR
    u[19] = p.overlayDim

    u[20] = p.beat.beatPhase
    u[21] = p.beat.beatPulse
    u[22] = p.beat.barPhase
    u[23] = p.beat.phraseIndex

    u[24] = p.beat.trackEnergy
    u[25] = p.beat.danceability
    u[26] = p.beat.sectionState
    u[27] = p.beat.keyIndex

    paletteToFloatArray(pal, u, 28)

    u[44] = this.hasCover ? 1 : 0
    u[45] = p.ambient ? 1 : 0
    u[46] = p.quality
    u[47] = p.lightMode ? 1 : 0

    const gl = this.gl
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, u)
  }
}

function shaderKeyForSinglePass(mode: VisualizerModeId): VisualizerShaderKey {
  switch (mode) {
    case 'liquid-aura':
      return 'liquidAura'
    case 'sonic-ridge':
      return 'sonicRidge'
    case 'harmonic-cymatics':
      return 'harmonicCymatics'
    case 'cover-stage':
      return 'coverStage'
    default:
      return 'liquidAura'
  }
}

/** Graceful Canvas2D fallback when WebGL2 is unavailable (e.g. headless software contexts). */
export class Canvas2DVisualizerRenderer {
  private readonly ctx: CanvasRenderingContext2D | null

  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')
  }

  setCoverImage(): void {
    // Fallback uses extracted palette directly.
  }

  resetHistory(): void {}

  render(width: number, height: number, _dpr: number, params: VisualizerRenderParams): void {
    const ctx = this.ctx
    if (!ctx) return
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
      ctx.canvas.width = w
      ctx.canvas.height = h
    }

    const pal = params.palette
    const rgb = (c: readonly [number, number, number], a = 1): string =>
      `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`

    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.72)
    grad.addColorStop(0, rgb(pal.primary, 0.85 * (1 - params.overlayDim * 0.5)))
    grad.addColorStop(0.55, rgb(pal.secondary, 0.45 * (1 - params.overlayDim * 0.5)))
    grad.addColorStop(1, rgb(pal.ground, 1))
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)

    // Render crisp spectrum bars + stereo waveform ribbon across viewport
    const bins = SPECTRUM_BINS
    const barW = w / bins
    ctx.fillStyle = rgb(pal.accent, 0.65 * (1 - params.overlayDim * 0.45))
    for (let i = 0; i < bins; i++) {
      const barH = params.frame.spectrum[i]! * h * 0.45
      ctx.fillRect(i * barW + 1, h - barH, Math.max(1, barW - 2), barH)
    }

    ctx.strokeStyle = rgb(pal.accent, 0.9 * (1 - params.overlayDim * 0.45))
    ctx.lineWidth = 2
    ctx.beginPath()
    for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
      const x = (i / (WAVEFORM_SAMPLES - 1)) * w
      const y = h * 0.45 + params.frame.waveformL[i]! * h * 0.18
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }

  dispose(): void {}
}

/** Creates a WebGL2 visualizer renderer if supported, otherwise falls back to Canvas2D. */
export function createVisualizerRenderer(
  canvas: HTMLCanvasElement,
): WebGL2VisualizerRenderer | Canvas2DVisualizerRenderer {
  try {
    return new WebGL2VisualizerRenderer(canvas)
  } catch {
    return new Canvas2DVisualizerRenderer(canvas)
  }
}
