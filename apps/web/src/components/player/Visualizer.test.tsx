import { createInitialSession, type EngineEvent } from '@squirmy/client-core'
import type { JamJoined, JamSnapshot, QueueEntry, SignalPath } from '@squirmy/contracts'
import { createVisualizerFrame, decodeTelemetryFrame, encodeVisualizerFrame, TELEMETRY_FRAME_BYTES, VISUALIZER_MODES } from '@squirmy/visualizers'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { AppearanceSettings } from '@/components/settings/AppearanceSettings'
import { TooltipProvider } from '@/components/ui/tooltip'
import { album, allTracks, lyricsFor, track } from '@/fixtures/catalog'
import { FixtureProviders } from '@/fixtures/FixtureProviders'
import { reloadAudioSettings, setAudioSettings } from '@/player/audio-settings'
import { EngineContext } from '@/player/engine/engine-context'
import type { BrowserEngine } from '@/player/engine/types'
import { getVisualizerSettings, reloadVisualizerSettings, setVisualizerSettings, VISUALIZER_STORAGE_KEY } from '@/player/visualizer-settings'
import { VisualizerTelemetryContext, type VisualizerTelemetrySource } from '@/player/visualizer-telemetry'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { NowPlaying } from './NowPlaying'
import { PopOutPlayer } from './PopOutPlayer'

const jamVisualizerSpy = {
  created: [] as Array<{ token: string }>,
  disposed: 0,
  push: null as ((frame: ArrayBuffer | Uint8Array) => void) | null,
}

vi.mock('@/jam/visualizer-socket', async importOriginal => {
  const actual = await importOriginal<typeof import('@/jam/visualizer-socket')>()
  const createJamVisualizerClient = (jamToken: string, fallbackServerNow: () => number) => {
    jamVisualizerSpy.created.push({ token: jamToken })
    return {
      watchVisualizer: (listener: (frame: ArrayBuffer | Uint8Array) => void) => {
        jamVisualizerSpy.push = listener
        return () => { jamVisualizerSpy.push = null }
      },
      serverNow: fallbackServerNow,
      dispose: () => {
        jamVisualizerSpy.disposed += 1
        jamVisualizerSpy.push = null
      },
    }
  }
  return {
    ...actual,
    createJamVisualizerClient,
    createLazyJamVisualizerTelemetry: (jamToken: string, fallbackServerNow: () => number) => {
      let active: ReturnType<typeof createJamVisualizerClient> | null = null
      let watchers = 0
      return {
        watchVisualizer: (listener: (frame: ArrayBuffer | Uint8Array) => void) => {
          if (!active) active = createJamVisualizerClient(jamToken, fallbackServerNow)
          watchers += 1
          const unsub = active.watchVisualizer(listener)
          return () => {
            unsub()
            watchers -= 1
            if (watchers <= 0 && active) {
              active.dispose()
              active = null
            }
          }
        },
        serverNow: () => active?.serverNow() ?? fallbackServerNow(),
      }
    },
  }
})

const fake2dContext = () => ({
  canvas: { width: 300, height: 150 },
  putImageData: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  stroke: vi.fn(),
  createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 1,
  lineJoin: 'round',
  lineCap: 'round',
  globalAlpha: 1,
})

const losslessSignal: SignalPath = {
  deviceId: 'this-browser',
  entryId: 'entry-1',
  trackId: 'track-1',
  source: {
    versionId: null,
    codec: 'flac',
    lossless: true,
    bitrate: 1_411_000,
    sampleRate: 96_000,
    bitDepth: 24,
    channels: 2,
    bytes: 40_000_000,
  },
  delivery: {
    profile: 'original',
    transcoded: false,
    codec: 'flac',
    lossless: true,
    bitrate: 1_411_000,
    sampleRate: 96_000,
    bitDepth: 24,
    channels: 2,
    reason: null,
    local: false,
  },
  normalization: {
    mode: 'auto',
    applied: 'album',
    gainDb: -2.4,
    targetLufs: -18,
    limitDb: 0,
  },
}

beforeEach(() => {
  localStorage.clear()
  reloadVisualizerSettings()
  reloadAudioSettings()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((type: string) => {
    if (type === '2d') return fake2dContext() as unknown as CanvasRenderingContext2D
    return null
  })
})

afterEach(() => {
  localStorage.clear()
  reloadVisualizerSettings()
  reloadAudioSettings()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('GPU visualizer in NowPlaying & LeanBack', () => {
  it('enters visualizer from the toolbar button, cycles modes with [ and ] and radios, and toggles lyrics with Y', async () => {
    const { services } = fakeServices()
    renderWithApp(<NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />, '/', services)

    // Default Now Playing has no visualizer stage mounted.
    expect(document.querySelector('[data-slot="visualizer-stage"]')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Visualizer' }))
    const stage = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="visualizer-stage"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(stage).toHaveAttribute('data-visualizer-mode', 'liquid-aura')
    expect(document.querySelector('[data-slot="visualizer-canvas"]')).not.toBeNull()

    // All 6 mode pills appear in the floating radio group.
    const modeGroup = screen.getByRole('radiogroup', { name: 'Visualizer mode' })
    expect(within(modeGroup).getAllByRole('radio').map(el => el.textContent)).toEqual(
      VISUALIZER_MODES.map(mode => mode.shortName),
    )

    // ] advances to Feedback Warp, [ steps back to Liquid Aura.
    const leanBack = screen.getByLabelText('Full screen player')
    fireEvent.keyDown(leanBack, { key: ']' })
    expect(stage).toHaveAttribute('data-visualizer-mode', 'feedback-warp')
    fireEvent.keyDown(leanBack, { key: '[' })
    expect(stage).toHaveAttribute('data-visualizer-mode', 'liquid-aura')

    // Selecting Scope radio shows the Studio Scope HUD.
    await userEvent.click(within(modeGroup).getByRole('radio', { name: 'Scope' }))
    expect(stage).toHaveAttribute('data-visualizer-mode', 'studio-scope')
    expect(document.querySelector('[data-slot="studio-scope-hud"]')).not.toBeNull()

    // Y toggles lyrics over the visualizer without exiting visualizer mode.
    expect(getVisualizerSettings().showLyrics).toBe(true)
    fireEvent.keyDown(leanBack, { key: 'y' })
    expect(getVisualizerSettings().showLyrics).toBe(false)
    expect(document.querySelector('[data-slot="visualizer-stage"]')).not.toBeNull()

    // V toggles visualizer off back to standard LeanBack.
    fireEvent.keyDown(leanBack, { key: 'v' })
    expect(document.querySelector('[data-slot="visualizer-stage"]')).toBeNull()
    expect(document.querySelector('[data-lean-back]')).not.toBeNull()
  })

  it('displays signal-path codec, sample rate, bit depth, normalization, EQ and BPM/key in Studio Scope HUD', async () => {
    setVisualizerSettings({ mode: 'studio-scope' })
    setAudioSettings({ equalizer: { preset: 'bassBoost', custom: Array(10).fill(0) } })
    const { services } = fakeServices()

    renderWithApp(
      <FixtureProviders initial={{ signal: losslessSignal }}>
        <NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} visualizer />
      </FixtureProviders>,
      '/',
      services,
    )

    const hud = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="studio-scope-hud"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(hud).toHaveTextContent('FLAC')
    expect(hud).toHaveTextContent('96 kHz')
    expect(hud).toHaveTextContent('24-bit')
    expect(hud).toHaveTextContent('NORM −2.4 dB')
    expect(hud).toHaveTextContent('EQ ON')
    await waitFor(() => {
      expect(hud).toHaveTextContent('120 BPM')
      expect(hud).toHaveTextContent('8A · A minor')
    })
  })

  it('shows the Live sync indicator when receiving remote binary visualizer telemetry', async () => {
    let pushFrame: ((frame: ArrayBuffer | Uint8Array) => void) | null = null
    const nowMs = Date.now()
    const telemetry: VisualizerTelemetrySource = {
      watchVisualizer: listener => {
        pushFrame = listener
        return () => { pushFrame = null }
      },
      serverNow: () => nowMs + 100,
    }
    const { services } = fakeServices()

    renderWithApp(
      <VisualizerTelemetryContext value={telemetry}>
        <FixtureProviders initial={{ activeDeviceId: 'phone', playing: true }}>
          <NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} visualizer />
        </FixtureProviders>
      </VisualizerTelemetryContext>,
      '/',
      services,
    )

    await waitFor(() => expect(pushFrame).not.toBeNull())

    // Push a pair of valid 48-byte binary frames covering the jitter buffer's playback timestamp.
    const frame = createVisualizerFrame()
    frame.bass = 0.8
    frame.mid = 0.5
    frame.high = 0.4
    frame.spectrum.fill(0.6)
    act(() => {
      pushFrame!(encodeVisualizerFrame(frame, nowMs - 40, true, true))
      pushFrame!(encodeVisualizerFrame(frame, nowMs + 20, true, true))
    })

    await waitFor(() => {
      expect(document.querySelector('[data-slot="visualizer-live-sync"]')).not.toBeNull()
    })
    expect(screen.getByText('Live sync')).toBeVisible()
  })

  it('renders reactive Liquid Aura canvas behind Now Playing only when ambientBackdrop is enabled', async () => {
    const { services } = fakeServices()
    setVisualizerSettings({ ambientBackdrop: true })
    renderWithApp(<NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />, '/', services)

    await waitFor(() => {
      const canvas = document.querySelector<HTMLElement>('[data-slot="visualizer-canvas"]')
      expect(canvas).not.toBeNull()
      expect(canvas).toHaveAttribute('data-mode', 'liquid-aura')
    })
  })
})

describe('PopOutPlayer mini oscilloscope', () => {
  it('renders the 36px oscilloscope inside the PiP window using its own window rAF and honors popOutScope', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const target = frame.contentWindow!
    const targetRaf = vi.spyOn(target, 'requestAnimationFrame')
    const mainRaf = vi.spyOn(window, 'requestAnimationFrame')
    // Stub 2d context inside the iframe's own HTMLCanvasElement prototype.
    const iframeCanvasProto = (target as unknown as { HTMLCanvasElement: typeof HTMLCanvasElement }).HTMLCanvasElement.prototype
    vi.spyOn(iframeCanvasProto, 'getContext').mockReturnValue(fake2dContext() as unknown as CanvasRenderingContext2D)

    try {
      const { unmount } = renderWithApp(<PopOutPlayer target={target} />)
      expect(target.document.querySelector('[data-slot="pop-out-scope"]')).not.toBeNull()
      expect(targetRaf).toHaveBeenCalled()
      expect(mainRaf).not.toHaveBeenCalled()

      // Turning off popOutScope removes the oscilloscope strip immediately.
      act(() => setVisualizerSettings({ popOutScope: false }))
      expect(target.document.querySelector('[data-slot="pop-out-scope"]')).toBeNull()
      unmount()
    } finally {
      frame.remove()
    }
  })
})

describe('Global shortcut, Command Palette, and Appearance settings', () => {
  it('opens the visualizer from anywhere with V and switches modes via Command Palette', async () => {
    const fake = fakeServices()
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1440)
    renderWithApp(<AppRoutes />, '/', fake.services)
    await screen.findByRole('main', { hidden: true })

    await userEvent.keyboard('v')
    await waitFor(() => expect(document.querySelector('[data-slot="visualizer-stage"]')).not.toBeNull())

    // Open Command Palette and jump directly to Sonic Ridge.
    await userEvent.keyboard('{Control>}k{/Control}')
    const search = await screen.findByRole('combobox', { name: 'Search' })
    await userEvent.type(search, '>sonic ridge')
    await userEvent.click(await screen.findByRole('option', { name: 'Visualizer: Sonic Ridge' }))

    await waitFor(() => {
      expect(document.querySelector('[data-slot="visualizer-stage"]')).toHaveAttribute('data-visualizer-mode', 'sonic-ridge')
    })
  }, 15_000)

  it('exposes Visualizer settings in AppearanceSettings and persists changes', async () => {
    renderWithApp(<AppearanceSettings />)

    const ambientToggle = screen.getByRole('switch', { name: 'Reactive Liquid Aura backdrop' })
    expect(ambientToggle).not.toBeChecked()
    await userEvent.click(ambientToggle)
    expect(ambientToggle).toBeChecked()

    const scopeToggle = screen.getByRole('switch', { name: 'Mini oscilloscope in pop-out player' })
    expect(scopeToggle).toBeChecked()
    await userEvent.click(scopeToggle)
    expect(scopeToggle).not.toBeChecked()

    await userEvent.click(screen.getByRole('combobox', { name: 'Default mode' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Harmonic Cymatics' }))

    await userEvent.click(screen.getByRole('combobox', { name: 'Render quality' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Low (battery saver)' }))

    expect(JSON.parse(localStorage.getItem(VISUALIZER_STORAGE_KEY)!)).toEqual({
      mode: 'harmonic-cymatics',
      ambientBackdrop: true,
      showLyrics: true,
      quality: 'low',
      popOutScope: false,
    })
  })
})

describe('Active-device telemetry publisher', () => {
  it('streams 48-byte binary visualizer frames only while demand is active and playing locally', async () => {
    const { services, socket } = fakeServices()
    const emitted: Array<{ event: string; payload: unknown }> = []
    vi.spyOn(socket, 'emit').mockImplementation((...args: unknown[]) => {
      emitted.push({ event: String(args[0]), payload: args[1] })
      return socket
    })

    const fakeAnalyser = {
      fftSize: 2048,
      frequencyBinCount: 1024,
      context: { sampleRate: 48_000 },
      getFloatFrequencyData: (out: Float32Array) => out.fill(-28),
      getFloatTimeDomainData: (out: Float32Array) => {
        for (let i = 0; i < out.length; i++) out[i] = Math.sin(i * 0.1) * 0.4
      },
    } as unknown as AnalyserNode

    const listeners = new Set<(event: EngineEvent) => void>()
    const fakeEngine: BrowserEngine = {
      canBoost: false,
      limiter: false,
      load: vi.fn(),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setGain: vi.fn(),
      setRate: vi.fn(),
      setEqualizer: vi.fn(),
      setOutputDevice: vi.fn(async () => {}),
      stop: vi.fn(),
      unlock: vi.fn(),
      warm: vi.fn(),
      isBlocked: () => false,
      analyser: () => fakeAnalyser,
      activeTiming: () => ({ bpm: 124, beatOffsetMs: 120, audibleStartMs: 0, audibleEndMs: 180_000, introEndMs: 8000, outroStartMs: 170_000 }),
      getStatus: () => ({ state: 'playing', entryId: socket.session.current?.id ?? null, positionMs: 1000 }),
      playbackQuery: () => ({}),
      subscribe: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      dispose: vi.fn(),
    }

    const blueHour = album('blue-hour')
    renderWithApp(
      <EngineContext value={{ engine: fakeEngine, replace: vi.fn() }}><AppRoutes /></EngineContext>,
      `/album/${blueHour.id}`,
      services,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Play & more' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play' }))
    await waitFor(() => expect(socket.session.current).not.toBeNull())

    // With demand=false, zero visualizer:frame packets are sent.
    expect(emitted.filter(entry => entry.event === 'visualizer:frame')).toHaveLength(0)

    // Turn demand on -> active device streams valid 48-byte binary frames.
    act(() => socket.serverEmit('visualizer:demand', { active: true }))

    await waitFor(() => {
      const frames = emitted.filter(entry => entry.event === 'visualizer:frame')
      expect(frames.length).toBeGreaterThan(0)
      const payload = frames[0]!.payload as Uint8Array
      expect(payload).toBeInstanceOf(Uint8Array)
      expect(payload.byteLength).toBe(TELEMETRY_FRAME_BYTES)
      const decoded = decodeTelemetryFrame(payload)
      expect(decoded).not.toBeNull()
      expect(decoded!.playing).toBe(true)
      expect(decoded!.beatLocked).toBe(true)
    })

    // Turn demand off -> stops streaming.
    act(() => socket.serverEmit('visualizer:demand', { active: false }))
    const countAfterOff = emitted.filter(entry => entry.event === 'visualizer:frame').length
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(emitted.filter(entry => entry.event === 'visualizer:frame')).toHaveLength(countAfterOff)
  }, 15_000)
})

describe('Listen Together guest visualizer', () => {
  afterEach(() => {
    sessionStorage.clear()
    jamVisualizerSpy.created.length = 0
    jamVisualizerSpy.disposed = 0
    jamVisualizerSpy.push = null
  })

  it('connects /jam-visualizer and fetches /api/v1/jam/tracks/:id/sonic only while guest visualizer is open', async () => {
    const link = 'b'.repeat(32)
    const guestToken = 'guest-vis-token'
    const song = track('night-swimming')
    const now = Date.now()
    const currentEntry: QueueEntry = {
      id: 'night-swimming',
      trackId: song.id,
      albumId: song.album?.id ?? null,
      durationMs: song.durationMs,
      state: 'ready',
    }
    const snapshot: JamSnapshot = {
      version: 1,
      queueVersion: 1,
      hostName: 'Kai',
      deviceName: 'Kitchen',
      outputId: 'speaker-1',
      volume: 0.7,
      serverTime: now,
      members: [{ userId: '00000000-0000-4000-8000-000000000001', name: 'Kai', joinedAt: now }],
      state: { ...createInitialSession(), current: currentEntry, playing: true, anchorAt: now, positionMs: 5000 },
      queue: { manual: [], queue: [], autoplayQueue: [] },
    }
    const joined: JamJoined = { guestToken, participantId: '00000000-0000-4000-8000-000000000002', snapshot }
    const sonicCalls: Array<{ path: string; init: RequestInit }> = []
    const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
      const url = new URL(path, 'https://example.test')
      const route = url.pathname.slice('/api/v1/jam/'.length)
      if (route === 'join') return Response.json(joined)
      if (route === 'session') return new Promise<Response>(() => {})
      if (route === 'tracks/summaries') {
        const wanted: { id: string }[] = JSON.parse(String(init.body)).tracks
        return Response.json({ tracks: wanted.map(({ id }) => allTracks.find(t => t.id === id)), requestedIds: wanted.map(t => t.id) })
      }
      if (route === `tracks/${song.id}/lyrics`) return Response.json(lyricsFor(song.id))
      if (route === `tracks/${song.id}/sonic`) {
        sonicCalls.push({ path, init })
        return Response.json({
          analyzed: true,
          bpm: 128,
          bpmSource: 'analysis',
          key: 'C minor',
          camelot: '5A',
          keySource: 'analysis',
          energy: 0.8,
          danceability: 0.75,
          moods: [],
          files: [],
        })
      }
      throw new Error(`Unexpected guest request: ${path}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const view = render(
      <MemoryRouter initialEntries={[`/jam/${link}`]}>
        <TooltipProvider><AppRoutes /></TooltipProvider>
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: song.title })
    // Before opening visualizer: zero /jam-visualizer connections and zero /sonic fetches!
    expect(jamVisualizerSpy.created).toHaveLength(0)
    expect(sonicCalls).toHaveLength(0)

    setVisualizerSettings({ mode: 'studio-scope' })
    await userEvent.click(screen.getByRole('button', { name: 'Visualizer' }))

    await waitFor(() => {
      expect(document.querySelector('[data-slot="visualizer-stage"]')).not.toBeNull()
      expect(jamVisualizerSpy.created).toEqual([{ token: guestToken }])
      expect(sonicCalls).toHaveLength(1)
    })

    // Verify guest sonic request sends X-Jam-Token with no cookies.
    expect(sonicCalls[0]!.init).toMatchObject({ credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' })
    expect(new Headers(sonicCalls[0]!.init.headers).get('X-Jam-Token')).toBe(guestToken)
    await waitFor(() => {
      const hud = document.querySelector('[data-slot="studio-scope-hud"]')
      expect(hud).toHaveTextContent('128 BPM')
      expect(hud).toHaveTextContent('5A · C minor')
    })

    // Closing the visualizer disposes the `/jam-visualizer` socket immediately.
    await userEvent.click(screen.getByRole('button', { name: 'Close visualizer' }))
    await waitFor(() => expect(document.querySelector('[data-slot="visualizer-stage"]')).toBeNull())
    expect(jamVisualizerSpy.disposed).toBe(1)
    view.unmount()
  }, 15_000)
})
