import { MILKDROP_FFT_SIZE, milkdropPreset, type MilkdropAudioLevels } from '@squirmy/client-core'
// @ts-expect-error butterchurn ships an untyped UMD bundle.
import butterchurnModule from 'butterchurn/lib/butterchurn.min.js'
// @ts-expect-error butterchurnExtraImages ships an untyped UMD bundle.
import extraImagesModule from 'butterchurn/lib/butterchurnExtraImages.min.js'
import { cloneMilkdropPreset, type MilkdropPresetData } from '../../../../../../packages/visualizers/milkdrop/presets.js'

type ButterchurnVisualizer = {
  loadPreset(preset: MilkdropPresetData, blendTime?: number): void
  loadExtraImages(imageData: Record<string, unknown>): void
  setRendererSize(
    width: number,
    height: number,
    opts?: { pixelRatio?: number; meshWidth?: number; meshHeight?: number; textureRatio?: number },
  ): void
  render(opts?: { elapsedTime?: number; audioLevels?: MilkdropAudioLevels }): void
}

type ButterchurnApi = {
  createVisualizer(
    audioContext: AudioContext | null,
    canvas: HTMLCanvasElement,
    opts: {
      width: number
      height: number
      pixelRatio?: number
      meshWidth?: number
      meshHeight?: number
      textureRatio?: number
    },
  ): ButterchurnVisualizer
}

type ExtraImagesApi = {
  getImages?: () => Record<string, unknown>
}

export type MilkdropRenderer = {
  resize(width: number, height: number): void
  loadPreset(presetId: string, blendSeconds?: number): void
  draw(elapsedSeconds: number, audioLevels: MilkdropAudioLevels): void
  dispose(): void
}

export type MilkdropStereoTap = {
  readonly node: AnalyserNode
  read(): MilkdropAudioLevels
  dispose(): void
}

function unwrapDefault<T>(mod: unknown): T {
  let current = mod
  while (current && (typeof current === 'object' || typeof current === 'function') && 'default' in current) {
    const next = (current as { default?: unknown }).default
    if (!next || next === current) break
    current = next
  }
  return current as T
}

const WEBGL_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: false,
}

const DEFAULT_MESH_WIDTH = 48
const DEFAULT_MESH_HEIGHT = 36

export function createMilkdropRenderer(canvas: HTMLCanvasElement, initialPresetId: string): MilkdropRenderer {
  const gl = canvas.getContext('webgl2', WEBGL_ATTRIBUTES)
  if (!gl) throw new Error('WebGL 2 unavailable')

  const initialWidth = Math.max(1, Math.round(canvas.width || canvas.clientWidth || 800))
  const initialHeight = Math.max(1, Math.round(canvas.height || canvas.clientHeight || 600))
  canvas.width = initialWidth
  canvas.height = initialHeight

  const butterchurn = unwrapDefault<ButterchurnApi>(butterchurnModule)
  let visualizer: ButterchurnVisualizer | null = butterchurn.createVisualizer(null, canvas, {
    width: initialWidth,
    height: initialHeight,
    pixelRatio: 1,
    meshWidth: DEFAULT_MESH_WIDTH,
    meshHeight: DEFAULT_MESH_HEIGHT,
    textureRatio: 1,
  })

  try {
    const extraImagesApi = unwrapDefault<ExtraImagesApi>(extraImagesModule)
    const extraImages = typeof extraImagesApi?.getImages === 'function' ? extraImagesApi.getImages() : null
    if (extraImages && typeof visualizer.loadExtraImages === 'function') {
      visualizer.loadExtraImages(extraImages)
    }
  } catch {
    // Extra textures are optional; some presets work without them and headless environments may skip Image decoding.
  }

  let currentWidth = initialWidth
  let currentHeight = initialHeight
  let activePresetId = milkdropPreset(initialPresetId).id
  let disposed = false
  visualizer.loadPreset(cloneMilkdropPreset(activePresetId), 0)

  return {
    resize(width: number, height: number) {
      if (disposed || !visualizer) return
      const nextWidth = Math.max(1, Math.round(width))
      const nextHeight = Math.max(1, Math.round(height))
      if (nextWidth === currentWidth && nextHeight === currentHeight) return
      currentWidth = nextWidth
      currentHeight = nextHeight
      canvas.width = nextWidth
      canvas.height = nextHeight
      visualizer.setRendererSize(nextWidth, nextHeight, { pixelRatio: 1 })
    },
    loadPreset(presetId: string, blendSeconds = 0) {
      if (disposed || !visualizer) return
      const resolvedId = milkdropPreset(presetId).id
      if (resolvedId === activePresetId) return
      activePresetId = resolvedId
      const blend = Number.isFinite(blendSeconds) && blendSeconds > 0 ? blendSeconds : 0
      visualizer.loadPreset(cloneMilkdropPreset(resolvedId), blend)
    },
    draw(elapsedSeconds: number, audioLevels: MilkdropAudioLevels) {
      if (disposed || !visualizer) return
      // Butterchurn divides by cumulative elapsed time when computing FPS, so keep dt strictly positive.
      const elapsedTime = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0
        ? Math.max(1 / 240, Math.min(0.1, elapsedSeconds))
        : 1 / 60
      visualizer.render({ elapsedTime, audioLevels })
    },
    dispose() {
      if (disposed) return
      disposed = true
      visualizer = null
      try {
        if (!gl.isContextLost()) {
          gl.useProgram(null)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.bindTexture(gl.TEXTURE_2D, null)
          // Only explicitly lose the context once the canvas is detached so React StrictMode
          // dev re-mounts on the same DOM canvas keep a usable WebGL2 context.
          if (!canvas.isConnected) {
            gl.getExtension('WEBGL_lose_context')?.loseContext()
          }
        }
      } catch {
        // Ignore teardown errors on already-lost or stubbed WebGL contexts.
      }
    },
  }
}

/**
 * Passively taps the playback chain's AnalyserNode into 1024-sample mono + stereo L/R analysers
 * without altering the playback output path. Falls back to mono copied to L/R when the context
 * lacks ChannelSplitterNode (for example, in unit test mocks).
 */
export function createMilkdropStereoTap(analyser: AnalyserNode): MilkdropStereoTap {
  const timeByteArray = new Uint8Array(MILKDROP_FFT_SIZE).fill(128)
  const timeByteArrayL = new Uint8Array(MILKDROP_FFT_SIZE).fill(128)
  const timeByteArrayR = new Uint8Array(MILKDROP_FFT_SIZE).fill(128)
  const levels: MilkdropAudioLevels = { timeByteArray, timeByteArrayL, timeByteArrayR }

  let analyserM: AnalyserNode | null = null
  let splitter: ChannelSplitterNode | null = null
  let analyserL: AnalyserNode | null = null
  let analyserR: AnalyserNode | null = null
  let monoScratch: Uint8Array<ArrayBuffer> | null = null
  let disposed = false

  const context = analyser.context
  if (
    context
    && typeof context.createAnalyser === 'function'
    && typeof context.createChannelSplitter === 'function'
    && typeof analyser.connect === 'function'
  ) {
    try {
      const m = context.createAnalyser()
      m.fftSize = MILKDROP_FFT_SIZE
      m.smoothingTimeConstant = 0

      const split = context.createChannelSplitter(2)

      const left = context.createAnalyser()
      left.fftSize = MILKDROP_FFT_SIZE
      left.smoothingTimeConstant = 0

      const right = context.createAnalyser()
      right.fftSize = MILKDROP_FFT_SIZE
      right.smoothingTimeConstant = 0

      analyser.connect(m)
      analyser.connect(split)
      split.connect(left, 0)
      split.connect(right, 1)

      analyserM = m
      splitter = split
      analyserL = left
      analyserR = right
    } catch {
      try { if (analyserM) analyser.disconnect(analyserM) } catch {}
      try { if (splitter) analyser.disconnect(splitter) } catch {}
      try { splitter?.disconnect() } catch {}
      try { analyserM?.disconnect() } catch {}
      try { analyserL?.disconnect() } catch {}
      try { analyserR?.disconnect() } catch {}
      analyserM = null
      splitter = null
      analyserL = null
      analyserR = null
    }
  }

  return {
    node: analyser,
    read() {
      if (disposed) return levels
      if (analyserM && analyserL && analyserR) {
        analyserM.getByteTimeDomainData(timeByteArray)
        analyserL.getByteTimeDomainData(timeByteArrayL)
        analyserR.getByteTimeDomainData(timeByteArrayR)
        return levels
      }

      const sourceSize = Number.isFinite(analyser.fftSize) && analyser.fftSize > 0
        ? analyser.fftSize
        : MILKDROP_FFT_SIZE
      if (sourceSize === MILKDROP_FFT_SIZE) {
        analyser.getByteTimeDomainData(timeByteArray)
      } else {
        if (!monoScratch || monoScratch.length !== sourceSize) {
          monoScratch = new Uint8Array(sourceSize)
        }
        analyser.getByteTimeDomainData(monoScratch)
        if (sourceSize > MILKDROP_FFT_SIZE) {
          timeByteArray.set(monoScratch.subarray(sourceSize - MILKDROP_FFT_SIZE))
        } else {
          timeByteArray.fill(128)
          timeByteArray.set(monoScratch, MILKDROP_FFT_SIZE - sourceSize)
        }
      }
      timeByteArrayL.set(timeByteArray)
      timeByteArrayR.set(timeByteArray)
      return levels
    },
    dispose() {
      if (disposed) return
      disposed = true
      // Disconnect only the passive nodes we attached so the playback chain stays intact.
      if (analyserM) {
        try { analyser.disconnect(analyserM) } catch {}
        try { analyserM.disconnect() } catch {}
      }
      if (splitter) {
        try { analyser.disconnect(splitter) } catch {}
        try { splitter.disconnect() } catch {}
      }
      if (analyserL) {
        try { analyserL.disconnect() } catch {}
      }
      if (analyserR) {
        try { analyserR.disconnect() } catch {}
      }
      analyserM = null
      splitter = null
      analyserL = null
      analyserR = null
    },
  }
}
