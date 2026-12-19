import { runFfprobe } from '../../lib/ffmpeg.js'
import { libraryPath } from './files.js'
import { codecFamily, mimeFor, type MediaFile } from './profiles.js'

type Probe = { streams?: { codec_type: string; duration_ts?: number; time_base?: string }[] }

const MAX_CACHE_ENTRIES = 4096
const frameCache = new Map<string, number>()
const inFlight = new Map<string, Promise<number>>()

function cacheSet(key: string, value: number) {
  if (frameCache.has(key)) frameCache.delete(key)
  else if (frameCache.size >= MAX_CACHE_ENTRIES) frameCache.delete(frameCache.keys().next().value!)
  frameCache.set(key, value)
}

/**
 * Older FFmpeg versions decode a whole last AAC packet even when MP4 gives it a
 * shorter duration. Check the exact track duration when the measurement ends on a
 * packet boundary without a reported discard. Keep the decode count if the header
 * is missing or disagrees by more than a coded packet.
 *
 * Results are cached in a bounded LRU keyed by the file's identity and size/mtime so
 * playback descriptor and encoder runs do not probe the same AAC file twice.
 */
export async function fragmentedSourceFrames(file: MediaFile, input?: string): Promise<number | null> {
  const { decodedFrames: frames, decodedRate: rate, primingFrames, paddingFrames } = file
  if (!frames || !rate || primingFrames === null || paddingFrames !== 0 || (frames + primingFrames) % 1024 !== 0
    || codecFamily(file) !== 'aac' || mimeFor(file) !== 'audio/mp4') return frames

  const key = `${file.id}:${file.size}:${file.mtime.getTime()}:${frames}:${rate}:${primingFrames}`
  const cached = frameCache.get(key)
  if (cached !== undefined) {
    frameCache.delete(key)
    frameCache.set(key, cached)
    return cached
  }
  const active = inFlight.get(key)
  if (active) return active

  const work = (async () => {
    let probe: Probe
    try {
      probe = await runFfprobe(input ?? await libraryPath(file), 'stream=codec_type,duration_ts,time_base') as Probe
    } catch {
      return frames
    }
    const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
    const timeBase = /^(\d+)\/(\d+)$/.exec(audio?.time_base ?? '')
    let resolved = frames
    if (timeBase && audio?.duration_ts !== undefined) {
      const duration = audio.duration_ts * Number(timeBase[1]) * rate / Number(timeBase[2])
      if (Number.isSafeInteger(duration) && duration > 0 && frames - duration < 2048) {
        resolved = Math.min(duration, frames)
      }
    }
    cacheSet(key, resolved)
    return resolved
  })().finally(() => {
    if (inFlight.get(key) === work) inFlight.delete(key)
  })
  inFlight.set(key, work)
  return work
}
