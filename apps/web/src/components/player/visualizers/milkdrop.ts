import { MILKDROP_FFT_SIZE, milkdropPreset, nextMilkdropPreset, type MilkdropAudioLevels } from '@squirmy/client-core'
// @ts-expect-error butterchurn ships an untyped UMD bundle.
import butterchurnModule from 'butterchurn/lib/butterchurn.min.js'
import {
  loadMilkdropPreset,
  peekMilkdropPreset,
  prefetchMilkdropPreset,
  presetNeedsExtraImages,
  type MilkdropPresetData,
} from '../../../../../../packages/visualizers/milkdrop/manifest.js'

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

let extraImagesPromise: Promise<Record<string, unknown> | null> | null = null

function loadExtraImages(): Promise<Record<string, unknown> | null> {
  if (!extraImagesPromise) {
    extraImagesPromise = (
      // @ts-expect-error butterchurnExtraImages ships an untyped UMD bundle.
      import('butterchurn/lib/butterchurnExtraImages.min.js') as Promise<unknown>
    )
      .then(mod => {
        const extraImagesApi = unwrapDefault<ExtraImagesApi>(mod)
        return typeof extraImagesApi?.getImages === 'function' ? extraImagesApi.getImages() : null
      })
      .catch(() => null)
  }
  return extraImagesPromise
}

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

  let currentWidth = initialWidth
  let currentHeight = initialHeight
  let activePresetId = milkdropPreset(initialPresetId).id
  let disposed = false
  let presetLoaded = false
  let extraImagesAttached = false
  let loadToken = 0
  let pendingDraw: { elapsedSeconds: number; audioLevels: MilkdropAudioLevels } | null = null

  const renderFrame = (elapsedSeconds: number, audioLevels: MilkdropAudioLevels) => {
    if (disposed || !visualizer) return
    // Butterchurn divides by cumulative elapsed time when computing FPS, so keep dt strictly positive.
    const elapsedTime = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0
      ? Math.max(1 / 240, Math.min(0.1, elapsedSeconds))
      : 1 / 60
    visualizer.render({ elapsedTime, audioLevels })
  }

  const commitPreset = (preset: MilkdropPresetData, blend: number, extraImages: Record<string, unknown> | null) => {
    if (disposed || !visualizer) return
    if (extraImages && !extraImagesAttached && typeof visualizer.loadExtraImages === 'function') {
      try {
        visualizer.loadExtraImages(extraImages)
        extraImagesAttached = true
      } catch {
        // Extra textures are optional; some presets work without them and headless environments may skip Image decoding.
      }
    }
    visualizer.loadPreset(preset, presetLoaded ? blend : 0)
    presetLoaded = true
    if (pendingDraw) {
      const queued = pendingDraw
      pendingDraw = null
      renderFrame(queued.elapsedSeconds, queued.audioLevels)
    }
  }

  const schedulePresetLoad = (resolvedId: string, blend: number) => {
    const token = ++loadToken
    const needsExtra = presetNeedsExtraImages(resolvedId) && !extraImagesAttached
    const cached = peekMilkdropPreset(resolvedId)
    if (cached && !needsExtra) {
      commitPreset(cached, blend, null)
      return
    }
    const extraPromise = needsExtra ? loadExtraImages() : Promise.resolve(null)
    void Promise.all([loadMilkdropPreset(resolvedId), extraPromise]).then(([preset, extraImages]) => {
      if (disposed || !visualizer || token !== loadToken) return
      commitPreset(preset, blend, extraImages)
    }).catch(() => {
      // Leave the previous preset active if a chunk load fails.
    })
  }

  schedulePresetLoad(activePresetId, 0)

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
      schedulePresetLoad(resolvedId, blend)
      if (blend > 0) prefetchMilkdropPreset(nextMilkdropPreset(resolvedId, 1).id)
    },
    draw(elapsedSeconds: number, audioLevels: MilkdropAudioLevels) {
      if (disposed || !visualizer) return
      if (!presetLoaded) {
        pendingDraw = { elapsedSeconds, audioLevels }
        return
      }
      renderFrame(elapsedSeconds, audioLevels)
    },
    dispose() {
      if (disposed) return
      disposed = true
      loadToken += 1
      pendingDraw = null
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
