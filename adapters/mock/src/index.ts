/**
 * A mock acquisition provider for tests and demos. Whatever it is asked for, it delivers a
 * near-silent sine tone of the requested length, tagged with the requested title, artist,
 * album and identifiers. Switches make it slow, failing, wrong or priced, so every path of
 * the server's acquisition flow can be exercised. Needs ffmpeg.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ProviderCoverage, ProviderOffer, ProviderRecordingQuery, ProviderResolveItem } from '@squirmy/contracts'
import { createProviderServer, ProviderBusyError, type DeliveryFile, type ProviderServer } from '@squirmy/provider-kit'

const MAX_STDERR_BYTES = 64 * 1024

/** Runs a child process with native `signal` cancellation, waiting for exit before rejecting. */
function runCommand(command: string, args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], signal })
    const stderr: Buffer[] = []
    let stderrBytes = 0
    let abortErr: unknown
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve()
    }
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return
      const slice = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes)
      stderr.push(slice)
      stderrBytes += slice.length
    })
    child.on('error', (error) => {
      // Wait for `close` after an in-flight abort so the subprocess has exited before cleanup runs.
      if (signal?.aborted && child.pid !== undefined && (error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR')) {
        abortErr = error
        return
      }
      finish(error)
    })
    child.once('close', (code, term) => {
      if (abortErr !== undefined) return finish(abortErr)
      if (signal?.aborted) return finish(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
      if (code === 0) return finish()
      const detail = Buffer.concat(stderr).toString('utf8').trim()
      finish(new Error(`${command} exited with ${code === null ? `signal ${term}` : `code ${code}`}${detail ? `: ${detail}` : ''}`))
    })
  })
}

export type MockSettings = {
  secret: string
  coverage: ProviderCoverage
  kinds: ('recording' | 'album')[]
  /** Wait this long after accepting a job before delivering it. */
  delayMs: number
  /** Optional gate awaited before delivering `item`, for deterministic test synchronization. */
  beforeFetch?: (item: ProviderResolveItem, context: { signal: AbortSignal }) => Promise<void> | void
  /** Accept jobs, then report them failed. */
  fail: boolean
  /** Deliver a tone with a different title and length than the one asked for. */
  wrongFile: boolean
  /** Put a price on every offer. */
  priced: boolean
  /**
   * Changes what a delivered file says about itself, to stand in for a provider that tags
   * from its own catalog instead of from the request: another album title or year, no
   * identifiers, its own file names.
   */
  retag?: (track: MockTrack) => MockTrack
  /** Declines this many of the next new jobs as busy. */
  busyTimes: number
  /** Accepts jobs, then fails this many of the next ones as rate limited (`reason: "busy"`). */
  rateLimitedTimes: number
  /**
   * Which items `rateLimitedTimes` applies to; all by default. A test that counts the rate
   * limits one job met narrows it to that job's item, so a fetch still running from an
   * earlier test does not use one up.
   */
  rateLimits?: (item: ProviderResolveItem) => boolean
  /** The `version` it reports in `capabilities`; none by default. */
  version?: string
  /** The `maxConcurrent` it advertises. */
  maxConcurrent: number
  /** Which items it has; everything by default. */
  has: (item: ProviderResolveItem) => boolean
  /** Tones longer than this many seconds are cut short. */
  maxSeconds: number
  ffmpegPath: string
  /** Errors from background deliveries; printed by default. */
  onError?: (error: unknown) => void
}

export const defaultSettings: MockSettings = {
  secret: 'mock-provider-secret',
  coverage: 'assume_available',
  kinds: ['recording', 'album'],
  delayMs: 0,
  fail: false,
  wrongFile: false,
  priced: false,
  busyTimes: 0,
  rateLimitedTimes: 0,
  maxConcurrent: 4,
  has: () => true,
  maxSeconds: 1200,
  ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
}

export type MockProvider = ProviderServer & {
  /** Change switches at any time; they apply to the next request. */
  settings: MockSettings
  /** Every item it was asked to resolve, in order. */
  resolved: ProviderResolveItem[]
}

/** What one delivered file's tags say. `path` is its place inside the delivery when the provider names files itself. */
export type MockTrack = {
  title: string; artist: string; albumArtist?: string; album: string | null; durationMs: number | null; disc: number; position: number; total: number
  mbid: string | null; isrcs: string[]; year: number | null; path?: string
}
type Track = MockTrack

/**
 * The tone's frequency in Hz for a title and artist, so the same recording sounds the same
 * and others differ. Tones of one length and volume at one frequency are the same audio,
 * which the server de-duplicates by its hash: with only 800 whole-hertz pitches, two songs
 * of a test run shared one often enough that a delivery was taken for an earlier song. Steps
 * of a thousandth of a hertz over 200 to 2200 Hz still give different audio, even a second long.
 */
export function tonePitch(artist: string, title: string): string {
  const steps = createHash('sha256').update(`${artist}\n${title}`).digest().readUInt32BE(0) % 2_000_000
  return (200 + steps / 1000).toFixed(3)
}

/** Writes one tagged tone, the way the server's test fixtures do: -50 dB, below the loudness gate. */
async function writeTone(settings: MockSettings, file: string, track: Track, signal?: AbortSignal) {
  const seconds = Math.min(settings.maxSeconds, Math.max(1, Math.round((track.durationMs ?? 30_000) / 1000)))
  const tags: Record<string, string | number> = {
    title: track.title, artist: track.artist, album_artist: track.albumArtist ?? track.artist, track: `${track.position}/${track.total}`, disc: track.disc,
    ...(track.album ? { album: track.album } : {}),
    ...(track.year ? { date: track.year } : {}),
    ...(track.mbid ? { MUSICBRAINZ_TRACKID: track.mbid } : {}),
    ...(track.isrcs[0] ? { ISRC: track.isrcs[0] } : {}),
  }
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${tonePitch(track.artist, track.title)}:duration=${seconds}:sample_rate=44100`]
  args.push('-af', 'volume=-50dB', '-ac', '2', '-c:a', 'flac')
  for (const [key, value] of Object.entries(tags)) args.push('-metadata', `${key}=${value}`)
  args.push(file)
  await runCommand(settings.ffmpegPath, args, signal)
}

function recordingTrack(recording: ProviderRecordingQuery): Track {
  return {
    title: recording.title, artist: recording.artist, album: recording.album?.title ?? null, durationMs: recording.durationMs,
    disc: recording.album?.disc ?? 1, position: recording.album?.position ?? 1, total: recording.album?.position ?? 1,
    mbid: recording.mbid, isrcs: recording.isrcs, year: recording.album?.year ?? null,
  }
}

const safeName = (text: string) => text.replace(/[/\\:*?"<>|]/g, '_').slice(0, 100)

/** Creates the mock provider. Call `listen()` to start it. */
export function createMockProvider(overrides: Partial<MockSettings> = {}): MockProvider {
  const settings: MockSettings = { ...defaultSettings, ...overrides }
  const resolved: ProviderResolveItem[] = []
  const offers = new Map<string, ProviderResolveItem>()
  let serial = 0

  const server = createProviderServer({
    secret: settings.secret,
    onError: (error) => (settings.onError ?? ((reason: unknown) => console.error('[mock provider]', reason)))(error),
    busy() {
      if (settings.busyTimes <= 0) return false
      settings.busyTimes -= 1
      return true
    },
    get capabilities() {
      return {
        name: 'Mock tones', coverage: settings.coverage, kinds: settings.kinds, formats: ['flac'], maxConcurrent: settings.maxConcurrent,
        ...(settings.version ? { version: settings.version } : {}),
      }
    },
    resolve(item) {
      resolved.push(item)
      if (!settings.kinds.includes(item.kind) || !settings.has(item)) return []
      const offerId = `tone:${++serial}`
      offers.set(offerId, item)
      const tracks = item.kind === 'album' ? item.album.tracks.length : 1
      const offer: ProviderOffer = {
        offerId, format: 'flac', lossless: true, sampleRate: 44_100, bitDepth: 16, etaSeconds: Math.ceil(settings.delayMs / 1000) + tracks,
        ...(settings.priced ? { price: { amount: '0.99', currency: 'USD' } } : {}),
      }
      return [offer]
    },
    async fetch(offerId, { signal }) {
      const item = offers.get(offerId)
      if (!item) throw new Error(`Unknown offer ${offerId}`)
      signal.throwIfAborted()
      if (settings.beforeFetch) {
        await settings.beforeFetch(item, { signal })
        signal.throwIfAborted()
      }
      if (settings.delayMs > 0) await sleep(settings.delayMs, undefined, { signal })
      signal.throwIfAborted()
      if (settings.fail) throw new Error('The mock provider was told to fail')
      if (settings.rateLimitedTimes > 0 && (settings.rateLimits?.(item) ?? true)) {
        settings.rateLimitedTimes -= 1
        throw new ProviderBusyError('Rate limited by the source; try again shortly')
      }
      const tracks: Track[] = item.kind === 'recording'
        ? [recordingTrack(item.recording)]
        : item.album.tracks.filter((track) => track.wanted !== false).map((track) => ({
          title: track.title, artist: item.album.artist, album: item.album.title, durationMs: track.durationMs, disc: track.disc,
          position: track.position, total: item.album.tracks.filter((other) => other.disc === track.disc).length,
          mbid: track.recordingMbid, isrcs: track.isrcs, year: item.album.year,
        }))
      const folder = await mkdtemp(path.join(tmpdir(), 'squirmy-mock-provider-'))
      const cleanup = () => rm(folder, { recursive: true, force: true, maxRetries: 5 })
      const files: DeliveryFile[] = []
      const albumFolder = safeName(`${tracks[0]?.artist ?? 'Unknown'} - ${tracks[0]?.album ?? 'Singles'}`)
      try {
        for (const original of tracks) {
          signal.throwIfAborted()
          const wanted = settings.wrongFile
            ? { ...original, title: `${original.title} (Something Else)`, durationMs: (original.durationMs ?? 30_000) + 60_000, mbid: null, isrcs: [] }
            : original
          const track = settings.retag ? settings.retag(wanted) : wanted
          const name = `${String(track.position).padStart(2, '0')} ${safeName(track.title)}.flac`
          const file = path.join(folder, name)
          await mkdir(folder, { recursive: true })
          await writeTone(settings, file, track, signal)
          files.push({ path: file, name: track.path ?? `${albumFolder}/${name}` })
        }
      } catch (error) {
        await cleanup().catch(() => {})
        throw error
      }
      return { files, cleanup }
    },
  })
  return Object.assign(server, { settings, resolved })
}
