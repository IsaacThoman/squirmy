import type { StreamQuality } from '@squirmy/contracts'
import type { EngineEvent, EngineState, PlayerEngine } from './engine.js'

const ladder = ['original', 'high', 'data_saver'] as const satisfies readonly StreamQuality[]
const stallWindowMs = 45_000
const cooldownMs = 45_000
const cleanTracksToRecover = 3

/** Per-device streaming quality. The caller supplies a monotonic clock in milliseconds. */
export class AdaptiveBitrate {
  private tier: number
  private lastStall = -Infinity
  private canStepDownAt = -Infinity
  private cleanTracks = 0

  constructor(private target: StreamQuality, private enabled: boolean) {
    this.tier = ladder.indexOf(target)
  }

  get quality(): StreamQuality {
    return this.enabled ? ladder[this.tier]! : this.target
  }

  /** Returns whether the streaming preferences changed. */
  configure(target: StreamQuality, enabled: boolean): boolean {
    if (target === this.target && enabled === this.enabled) return false
    this.target = target
    this.enabled = enabled
    this.reset()
    return true
  }

  reset(): void {
    this.tier = ladder.indexOf(this.target)
    this.lastStall = -Infinity
    this.canStepDownAt = -Infinity
    this.cleanTracks = 0
  }

  /** Returns whether subsequent streams should use a lower tier. */
  recordStall(now: number): boolean {
    if (!this.enabled) return false
    this.cleanTracks = 0
    if (now < this.canStepDownAt || this.tier === ladder.length - 1) return false
    const withinWindow = now - this.lastStall <= stallWindowMs
    this.lastStall = now
    if (!withinWindow) return false
    this.tier += 1
    this.lastStall = -Infinity
    this.canStepDownAt = now + cooldownMs
    return true
  }

  /** Returns whether subsequent streams can try the next tier toward the target. */
  recordCleanTrack(): boolean {
    if (!this.enabled || this.tier === ladder.indexOf(this.target)) return false
    this.cleanTracks += 1
    if (this.cleanTracks < cleanTracksToRecover) return false
    this.tier -= 1
    this.cleanTracks = 0
    this.lastStall = -Infinity
    return true
  }
}

type Source = { entryId: string; remote: boolean }
type Loaded = Source & { state: EngineState; played: boolean; stalled: boolean }

function sourceOf(request: { entryId: string; url: string }): Source {
  return { entryId: request.entryId, remote: /^(?:https?:\/\/|\/)/i.test(request.url) }
}

function loaded(source: Source): Loaded {
  return { ...source, state: 'loading', played: false, stalled: false }
}

/**
 * Observes the session's engine port so ABR sees the source actually handed to the engine,
 * including preloads and descriptors reused across queue entries.
 */
export function adaptivePlayback(engine: PlayerEngine, abr: AdaptiveBitrate, now: () => number, qualityChanged: () => void): PlayerEngine {
  let current: Loaded | null = null
  let next: Source | null = null

  const follow = (entryId: string | null) => {
    if (current?.entryId === entryId) return
    current = next && next.entryId === entryId ? loaded(next) : null
    if (current) next = null
  }

  const observe = (event: EngineEvent) => {
    if (event.type === 'ended' && current?.entryId === event.entryId) {
      const clean = current.remote && current.played && !current.stalled
      current.played = false
      current.stalled = false
      // Gapless engines have promoted the preload before reporting the previous end.
      follow(engine.getStatus().entryId)
      if (clean && abr.recordCleanTrack()) qualityChanged()
    } else if (event.type === 'status') {
      const { entryId, state } = event.status
      follow(entryId)
      if (!current) return
      const stall = current.remote && current.state === 'playing' && state === 'buffering'
      current.state = state
      if (state === 'playing') current.played = true
      if (stall) {
        current.stalled = true
        if (abr.recordStall(now())) qualityChanged()
      }
    }
  }

  return {
    load: request => {
      const source = sourceOf(request)
      if (next?.entryId === source.entryId) {
        // Some engines reuse a preload by entry ID alone, so either URL can supply the bytes.
        source.remote &&= next.remote
        next = null
      }
      const stalled = current?.entryId === source.entryId && current.stalled
      current = { ...loaded(source), stalled }
      engine.load(request)
    },
    preload: request => {
      next = request && sourceOf(request)
      engine.preload(request)
    },
    play: () => engine.play(),
    pause: () => engine.pause(),
    seek: positionMs => engine.seek(positionMs),
    setGain: gain => engine.setGain(gain),
    setFade: engine.setFade && (level => engine.setFade!(level)),
    setRate: engine.setRate && (rate => engine.setRate!(rate)),
    stop: () => {
      current = next = null
      engine.stop()
    },
    getStatus: () => engine.getStatus(),
    subscribe: listener => engine.subscribe(event => {
      observe(event)
      listener(event)
    }),
  }
}
