import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'

const headerSize = 8
const maxMoofSize = 1024 * 1024
const maxMoovSize = 4 * 1024 * 1024
const writeCoalesceBytes = 64 * 1024
const streamChunkBytes = 64 * 1024
const indexReadBufferBytes = 256 * 1024
const streamReadBufferBytes = 256 * 1024
const sparseReadBytes = 16 * 1024
const defaultIndexCacheMaxEntries = 512
const defaultIndexCacheMaxBytes = 16 * 1024 * 1024
// Compact per-fragment typed-array layout: offset (f64) + baseTicks (f64) + mdatEnd (f64) + moofSize (u32).
const bytesPerIndexedFragment = 28
const indexEntryOverheadBytes = 256

type Box = { type: string; offset: number; end: number }

function* boxes(data: Buffer, start: number, end: number): Generator<Box> {
  for (let offset = start; offset < end;) {
    if (offset + headerSize > end) throw new Error('Incomplete MP4 box header')
    const rawSize = data.readUInt32BE(offset)
    let size = rawSize
    let bodyOffset = offset + headerSize
    if (rawSize === 1) {
      if (offset + 16 > end) throw new Error('Incomplete extended MP4 box header')
      const large = Number(data.readBigUInt64BE(offset + headerSize))
      if (!Number.isSafeInteger(large) || large < 16) throw new Error('Invalid extended MP4 box size')
      size = large
      bodyOffset = offset + 16
    } else if (rawSize === 0) {
      size = end - offset
    }
    if (size < bodyOffset - offset || offset + size > end) throw new Error('Invalid MP4 box size')
    yield { type: data.toString('ascii', offset + 4, offset + 8), offset: bodyOffset, end: offset + size }
    offset += size
  }
}

/**
 * FFmpeg writes one audio traf and trun per moof. Sample durations are explicit when
 * they differ, or inherited from tfhd when all packets are the same size in time.
 */
export function sampleDurations(moof: Buffer) {
  const traf = [...boxes(moof, headerSize, moof.length)].find(({ type }) => type === 'traf')
  if (!traf) throw new Error('Missing MP4 track fragment')
  const children = [...boxes(moof, traf.offset, traf.end)]
  const tfhd = children.find(({ type }) => type === 'tfhd')
  const trun = children.find(({ type }) => type === 'trun')
  if (!tfhd || !trun) throw new Error('Missing MP4 fragment header or run')
  const flags = moof.readUInt32BE(trun.offset)
  const count = moof.readUInt32BE(trun.offset + 4)
  if (!count) throw new Error('Empty MP4 fragment')
  if (flags & 0x100) {
    const first = trun.offset + 8 + (flags & 0x001 ? 4 : 0) + (flags & 0x004 ? 4 : 0)
    const stride = 4 + (flags & 0x200 ? 4 : 0) + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0)
    if (first + count * stride > trun.end) throw new Error('Incomplete MP4 sample table')
    return { first, last: first + (count - 1) * stride, count }
  }

  const defaults = moof.readUInt32BE(tfhd.offset)
  const duration = tfhd.offset + 8 + (defaults & 0x001 ? 8 : 0) + (defaults & 0x002 ? 4 : 0)
  if (!(defaults & 0x008) || duration + 4 > tfhd.end) throw new Error('Missing MP4 default duration')
  // Changing a shared default would change the timeline of the preceding samples too.
  return { first: duration, last: count === 1 ? duration : null, count }
}

/**
 * AAC and Opus decoders output whole packets. MSE needs the coded tail duration to
 * apply the append window to that padding. Only the last packet of an encode is short;
 * setting each run's last duration to the full frame leaves earlier fragments untouched.
 * FFmpeg's 500 ms fragments bound the moof size, and the media payload passes through
 * without buffering. Box sizes, data offsets and the cached seek index stay intact.
 * Small box headers and adjacent slices are coalesced to avoid tiny writes.
 */
export async function* rewritePacketDurations(source: AsyncIterable<Buffer>, packetFrames: number | 'source'): AsyncGenerator<Buffer> {
  let fullDuration = packetFrames === 'source' ? undefined : packetFrames
  const header = Buffer.alloc(headerSize)
  let filled = 0
  let remaining = 0
  let moof: Buffer | undefined
  let pending: Buffer[] = []
  let pendingBytes = 0

  const flush = (): Buffer | undefined => {
    if (pendingBytes === 0) return undefined
    const out = pending.length === 1 ? pending[0]! : Buffer.concat(pending, pendingBytes)
    pending = []
    pendingBytes = 0
    return out
  }

  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      if (remaining) {
        const size = Math.min(remaining, chunk.length - offset)
        if (moof) {
          chunk.copy(moof, moof.length - remaining, offset, offset + size)
        } else {
          const slice = chunk.subarray(offset, offset + size)
          if (pendingBytes === 0 && slice.length >= writeCoalesceBytes) {
            yield slice
          } else {
            pending.push(slice)
            pendingBytes += slice.length
            if (pendingBytes >= writeCoalesceBytes) {
              const out = flush()
              if (out) yield out
            }
          }
        }
        offset += size
        remaining -= size
        if (moof && !remaining) {
          const { first, last, count } = sampleDurations(moof)
          // A copied AAC stream can use a different frame size than the native encoder.
          if (fullDuration === undefined && count > 1) fullDuration = moof.readUInt32BE(first)
          if (last !== null) moof.writeUInt32BE(fullDuration ?? Math.max(1024, moof.readUInt32BE(last)), last)
          pending.push(moof)
          pendingBytes += moof.length
          moof = undefined
          if (pendingBytes >= writeCoalesceBytes) {
            const out = flush()
            if (out) yield out
          }
        }
        continue
      }
      const size = Math.min(headerSize - filled, chunk.length - offset)
      chunk.copy(header, filled, offset, offset + size)
      filled += size
      offset += size
      if (filled !== headerSize) continue

      const boxSize = header.readUInt32BE(0)
      if (boxSize < headerSize) throw new Error('Invalid streamed MP4 box size')
      remaining = boxSize - headerSize
      filled = 0
      if (header.toString('ascii', 4, 8) === 'moof') {
        if (!remaining || boxSize > maxMoofSize) throw new Error('Invalid MP4 movie fragment size')
        moof = Buffer.allocUnsafe(boxSize)
        header.copy(moof)
      } else {
        pending.push(Buffer.from(header))
        pendingBytes += headerSize
      }
    }
    // Flush accumulated output after each source chunk so live readers stay low-latency,
    // without flushing a lone 8-byte box header split across chunk boundaries.
    if (pendingBytes > headerSize) {
      const out = flush()
      if (out) yield out
    }
  }
  if (remaining || filled) throw new Error('Incomplete streamed MP4 box')
  const tail = flush()
  if (tail) yield tail
}

const fourcc = (tag: string) => Buffer.from(tag, 'ascii').readUInt32BE(0)
const FTYP = fourcc('ftyp')
const FREE = fourcc('free')
const SKIP = fourcc('skip')
const STYP = fourcc('styp')
const MOOV = fourcc('moov')
const MOOF = fourcc('moof')
const MDAT = fourcc('mdat')
const MFRA = fourcc('mfra')
const SIDX = fourcc('sidx')
const TRAF = fourcc('traf')
const TFHD = fourcc('tfhd')
const TFDT = fourcc('tfdt')

type TopBox = { type: number; offset: number; bodyOffset: number; end: number }

async function readExact(handle: FileHandle, offset: number, length: number): Promise<Buffer | null> {
  const buffer = Buffer.allocUnsafe(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, offset + done)
    if (bytesRead === 0) return null
    done += bytesRead
  }
  return buffer
}

/**
 * Forward-sliding buffered reader over a `FileHandle`. Normal 500 ms fMP4 fragments pack
 * dozens of `moof` + `mdat` headers into each 256 KiB sequential read; when `mdat` payloads
 * exceed the buffer window (e.g. hi-res FLAC), `readAheadBytes` drops to `sparseReadBytes`
 * so scanning still skips payloads in one syscall per fragment without reading unused audio.
 */
class BufferedFileReader {
  private readonly buf: Buffer
  private start = 0
  private end = 0
  private readAheadBytes: number

  constructor(private readonly handle: FileHandle, private readonly fileSize: number, bufferSize = indexReadBufferBytes) {
    const capacity = Math.min(bufferSize, Math.max(headerSize, fileSize))
    this.buf = Buffer.allocUnsafe(capacity)
    this.readAheadBytes = capacity
  }

  setSparseMode(sparse: boolean) {
    this.readAheadBytes = sparse ? Math.min(sparseReadBytes, this.buf.length) : this.buf.length
  }

  async slice(offset: number, length: number): Promise<Buffer | null> {
    if (offset < 0 || length < 0 || offset + length > this.fileSize) return null
    if (length === 0) return Buffer.alloc(0)
    if (offset >= this.start && offset + length <= this.end) {
      return this.buf.subarray(offset - this.start, offset - this.start + length)
    }
    if (length > this.buf.length) {
      return readExact(this.handle, offset, length)
    }
    const desired = Math.max(length, this.readAheadBytes)
    const target = Math.min(desired, this.buf.length, this.fileSize - offset)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await this.handle.read(this.buf, filled, target - filled, offset + filled)
      if (bytesRead === 0) return null
      filled += bytesRead
    }
    this.start = offset
    this.end = offset + filled
    return this.buf.subarray(0, length)
  }
}

async function readTopBox(reader: BufferedFileReader, offset: number, fileSize: number): Promise<TopBox | null> {
  if (offset >= fileSize || offset + headerSize > fileSize) return null
  const head = await reader.slice(offset, headerSize)
  if (!head) return null
  const rawSize = head.readUInt32BE(0)
  const type = head.readUInt32BE(4)
  if (rawSize === 1) {
    if (offset + 16 > fileSize) return null
    const ext = await reader.slice(offset + headerSize, 8)
    if (!ext) return null
    const large = Number(ext.readBigUInt64BE(0))
    if (!Number.isSafeInteger(large) || large < 16 || offset + large > fileSize) return null
    return { type, offset, bodyOffset: offset + 16, end: offset + large }
  }
  if (rawSize === 0) return { type, offset, bodyOffset: offset + headerSize, end: fileSize }
  if (rawSize < headerSize || offset + rawSize > fileSize) return null
  return { type, offset, bodyOffset: offset + headerSize, end: offset + rawSize }
}

/** Parses `moov` to confirm fragmented MP4 (`mvex`) and extract the audio track's `mdhd` timescale. */
function parseMoovTimescale(moovBody: Buffer): number | null {
  try {
    const top = [...boxes(moovBody, 0, moovBody.length)]
    if (!top.some(({ type }) => type === 'mvex')) return null
    const trak = top.find(({ type }) => type === 'trak')
    if (!trak) return null
    const mdia = [...boxes(moovBody, trak.offset, trak.end)].find(({ type }) => type === 'mdia')
    if (!mdia) return null
    const mdhd = [...boxes(moovBody, mdia.offset, mdia.end)].find(({ type }) => type === 'mdhd')
    if (!mdhd || mdhd.end - mdhd.offset < 16) return null
    const version = moovBody[mdhd.offset]
    if (version === 0) {
      const timescale = moovBody.readUInt32BE(mdhd.offset + 12)
      return timescale > 0 ? timescale : null
    }
    if (version === 1 && mdhd.end - mdhd.offset >= 24) {
      const timescale = moovBody.readUInt32BE(mdhd.offset + 20)
      return timescale > 0 ? timescale : null
    }
    return null
  } catch {
    return null
  }
}

type MoofTfdt = { decodeTime: bigint; valueOffset: number; is64: boolean }

/**
 * Extracts `tfdt` from a single-track `moof` and ensures `tfhd` does not carry an absolute
 * `base_data_offset` (which would break when slicing from mid-file). Scans box headers in-place
 * with numeric fourcc comparisons to avoid per-fragment allocations during indexing and streaming.
 */
function parseMoofTfdt(moof: Buffer, bodyStart: number): MoofTfdt | null {
  const moofEnd = moof.length
  let trafStart = -1
  let trafEnd = -1
  for (let offset = bodyStart; offset < moofEnd;) {
    if (offset + headerSize > moofEnd) return null
    const rawSize = moof.readUInt32BE(offset)
    const type = moof.readUInt32BE(offset + 4)
    let size = rawSize
    let childBody = offset + headerSize
    if (rawSize === 1) {
      if (offset + 16 > moofEnd) return null
      const large = Number(moof.readBigUInt64BE(offset + headerSize))
      if (!Number.isSafeInteger(large) || large < 16) return null
      size = large
      childBody = offset + 16
    } else if (rawSize === 0) {
      size = moofEnd - offset
    }
    if (size < childBody - offset || offset + size > moofEnd) return null
    if (type === TRAF) {
      if (trafStart !== -1) return null
      trafStart = childBody
      trafEnd = offset + size
    }
    offset += size
  }
  if (trafStart === -1) return null

  let tfhdStart = -1
  let tfhdEnd = -1
  let tfdtStart = -1
  let tfdtEnd = -1
  for (let offset = trafStart; offset < trafEnd;) {
    if (offset + headerSize > trafEnd) return null
    const rawSize = moof.readUInt32BE(offset)
    const type = moof.readUInt32BE(offset + 4)
    let size = rawSize
    let childBody = offset + headerSize
    if (rawSize === 1) {
      if (offset + 16 > trafEnd) return null
      const large = Number(moof.readBigUInt64BE(offset + headerSize))
      if (!Number.isSafeInteger(large) || large < 16) return null
      size = large
      childBody = offset + 16
    } else if (rawSize === 0) {
      size = trafEnd - offset
    }
    if (size < childBody - offset || offset + size > trafEnd) return null
    if (type === TFHD && tfhdStart === -1) {
      tfhdStart = childBody
      tfhdEnd = offset + size
    } else if (type === TFDT && tfdtStart === -1) {
      tfdtStart = childBody
      tfdtEnd = offset + size
    }
    offset += size
  }
  if (tfhdStart === -1 || tfdtStart === -1 || tfhdEnd - tfhdStart < 8) return null
  const tfhdFlags = moof.readUInt32BE(tfhdStart) & 0xffffff
  if ((tfhdFlags & 0x000001) !== 0) return null
  if (tfdtEnd - tfdtStart < 8) return null
  const version = moof[tfdtStart]
  if (version === 0) {
    return { decodeTime: BigInt(moof.readUInt32BE(tfdtStart + 4)), valueOffset: tfdtStart + 4, is64: false }
  }
  if (version === 1 && tfdtEnd - tfdtStart >= 12) {
    return { decodeTime: moof.readBigUInt64BE(tfdtStart + 4), valueOffset: tfdtStart + 4, is64: true }
  }
  return null
}

/** Rewrites `tfdt.baseMediaDecodeTime` in-place by subtracting `baseTicks`. */
export function rebaseMoofTfdt(moof: Buffer, baseTicks: bigint, bodyStart = headerSize): boolean {
  const tfdt = parseMoofTfdt(moof, bodyStart)
  if (!tfdt || tfdt.decodeTime < baseTicks) return false
  const rebased = tfdt.decodeTime - baseTicks
  if (tfdt.is64) moof.writeBigUInt64BE(rebased, tfdt.valueOffset)
  else moof.writeUInt32BE(Number(rebased), tfdt.valueOffset)
  return true
}

export type CachedMp4CacheKey = {
  path: string
  size: number
  mtimeMs: number
}

export type CachedMp4Index = {
  initEnd: number
  timescale: number
  count: number
  monotonic: boolean
  offsets: Float64Array
  baseTicks: Float64Array
  mdatEnds: Float64Array
  moofSizes: Uint32Array
  byteSize: number
}

export type CachedMp4SeekPlan = {
  /** End byte offset of the `ftyp`+`moov` init segment. */
  initEnd: number
  /** Byte offset of the selected `moof` box in the cached file. */
  fragmentOffset: number
  /** `tfdt.baseMediaDecodeTime` of the selected fragment in `mdhd` timescale ticks. */
  baseTicks: bigint
  /** Value for `X-Squirmy-Start-Frame` in the delivered sample rate clock. */
  startFrame: number
}

export type CachedMp4SeekOptions = {
  outputRate: number
  /** Requested target frame in the delivered sample rate clock. */
  targetFrame: number
  /** Extra frames before `targetFrame` so lossy decoders converge before the seek point. */
  prerollFrames: number
  /**
   * For `copy_mp4` remux seeks, clients do not subtract priming from `X-Squirmy-Start-Frame`,
   * so the header reports `fragmentFrame - subtractPriming`. For encode profiles this is 0.
   */
  subtractPriming: number
  /**
   * Immutable cache identity `(path, size, mtimeMs)` for reusing the parsed fragment index
   * across seeks on the same cached transcode.
   */
  cacheKey?: CachedMp4CacheKey
}

let indexCacheMaxEntries = defaultIndexCacheMaxEntries
let indexCacheMaxBytes = defaultIndexCacheMaxBytes
let indexCacheBytes = 0
let indexCacheEpoch = 0
const indexCache = new Map<string, CachedMp4Index>()
const indexInFlight = new Map<string, Promise<CachedMp4Index | null>>()

function serializeCacheKey(key: CachedMp4CacheKey): string {
  return `${key.path}\0${key.size}\0${key.mtimeMs}`
}

function evictIndexCacheToBudget(reserveEntries = 0, reserveBytes = 0) {
  while (
    indexCache.size > 0
    && (indexCache.size + reserveEntries > indexCacheMaxEntries || indexCacheBytes + reserveBytes > indexCacheMaxBytes)
  ) {
    const oldestKey = indexCache.keys().next().value!
    const oldest = indexCache.get(oldestKey)!
    indexCache.delete(oldestKey)
    indexCacheBytes -= oldest.byteSize
  }
}

function getCachedIndex(key: string): CachedMp4Index | undefined {
  const entry = indexCache.get(key)
  if (!entry) return undefined
  indexCache.delete(key)
  indexCache.set(key, entry)
  return entry
}

function putCachedIndex(key: string, entry: CachedMp4Index) {
  if (indexCacheMaxEntries <= 0 || entry.byteSize > indexCacheMaxBytes) return
  const existing = indexCache.get(key)
  if (existing) {
    indexCache.delete(key)
    indexCacheBytes -= existing.byteSize
  }
  evictIndexCacheToBudget(1, entry.byteSize)
  indexCache.set(key, entry)
  indexCacheBytes += entry.byteSize
}

/** Clears the cached fMP4 seek index LRU. Primarily for tests. */
export function clearCachedMp4IndexCache() {
  indexCacheEpoch++
  indexCache.clear()
  indexCacheBytes = 0
}

/** Reports current occupancy and bounds of the cached fMP4 seek index LRU. */
export function getCachedMp4IndexCacheStats() {
  return {
    entries: indexCache.size,
    bytes: indexCacheBytes,
    maxEntries: indexCacheMaxEntries,
    maxBytes: indexCacheMaxBytes,
  }
}

/** Overrides cached fMP4 seek index LRU bounds; null restores defaults. For tests. */
export function setCachedMp4IndexCacheLimits(limits: { maxEntries?: number; maxBytes?: number } | null) {
  indexCacheMaxEntries = limits?.maxEntries ?? defaultIndexCacheMaxEntries
  indexCacheMaxBytes = limits?.maxBytes ?? defaultIndexCacheMaxBytes
  evictIndexCacheToBudget()
}

/**
 * Scans a cached fragmented MP4 once using 256 KiB buffered reads and builds a compact
 * typed-array fragment index. Returns null when the file is not a cleanly sliceable fMP4.
 */
async function buildCachedMp4Index(handle: FileHandle, fileSize: number): Promise<CachedMp4Index | null> {
  if (fileSize < headerSize) return null
  const reader = new BufferedFileReader(handle, fileSize)

  let offset = 0
  let moov: TopBox | undefined
  while (!moov) {
    const box = await readTopBox(reader, offset, fileSize)
    if (!box) return null
    if (box.type === FTYP || box.type === FREE || box.type === SKIP || box.type === STYP) {
      offset = box.end
    } else if (box.type === MOOV) {
      moov = box
    } else {
      return null
    }
  }
  const moovBodySize = moov.end - moov.bodyOffset
  if (moovBodySize <= 0 || moovBodySize > maxMoovSize) return null
  const moovBody = await reader.slice(moov.bodyOffset, moovBodySize)
  if (!moovBody) return null
  const timescale = parseMoovTimescale(moovBody)
  if (!timescale) return null

  const initEnd = moov.end
  let capacity = Math.max(64, Math.min(8192, Math.ceil((fileSize - initEnd) / 16_384)))
  let offsets = new Float64Array(capacity)
  let baseTicks = new Float64Array(capacity)
  let mdatEnds = new Float64Array(capacity)
  let moofSizes = new Uint32Array(capacity)
  let count = 0
  let monotonic = true
  let prevTicks = -1

  offset = initEnd
  while (offset < fileSize) {
    const box = await readTopBox(reader, offset, fileSize)
    if (!box) return null
    if (box.type === MOOF) {
      const moofSize = box.end - box.offset
      if (moofSize > maxMoofSize) return null
      const moof = await reader.slice(box.offset, moofSize)
      if (!moof) return null
      const tfdt = parseMoofTfdt(moof, box.bodyOffset - box.offset)
      if (!tfdt) return null
      const decodeNumber = Number(tfdt.decodeTime)
      if (!Number.isSafeInteger(decodeNumber)) return null
      // Confirm the fragment's mdat is present and not truncated.
      const next = await readTopBox(reader, box.end, fileSize)
      if (!next || next.type !== MDAT) return null
      reader.setSparseMode(next.end - next.offset > indexReadBufferBytes)
      if (count === capacity) {
        capacity *= 2
        const nextOffsets = new Float64Array(capacity)
        nextOffsets.set(offsets)
        offsets = nextOffsets
        const nextTicks = new Float64Array(capacity)
        nextTicks.set(baseTicks)
        baseTicks = nextTicks
        const nextMdatEnds = new Float64Array(capacity)
        nextMdatEnds.set(mdatEnds)
        mdatEnds = nextMdatEnds
        const nextMoofSizes = new Uint32Array(capacity)
        nextMoofSizes.set(moofSizes)
        moofSizes = nextMoofSizes
      }
      offsets[count] = box.offset
      baseTicks[count] = decodeNumber
      mdatEnds[count] = next.end
      moofSizes[count] = moofSize
      if (count > 0 && decodeNumber < prevTicks) monotonic = false
      prevTicks = decodeNumber
      count++
      offset = next.end
      continue
    }
    if (box.type === MFRA) break
    offset = box.end
  }
  if (count === 0) return null

  const packed = new ArrayBuffer(count * bytesPerIndexedFragment)
  const packedOffsets = new Float64Array(packed, 0, count)
  const packedBaseTicks = new Float64Array(packed, count * 8, count)
  const packedMdatEnds = new Float64Array(packed, count * 16, count)
  const packedMoofSizes = new Uint32Array(packed, count * 24, count)
  packedOffsets.set(offsets.subarray(0, count))
  packedBaseTicks.set(baseTicks.subarray(0, count))
  packedMdatEnds.set(mdatEnds.subarray(0, count))
  packedMoofSizes.set(moofSizes.subarray(0, count))

  return {
    initEnd,
    timescale,
    count,
    monotonic,
    offsets: packedOffsets,
    baseTicks: packedBaseTicks,
    mdatEnds: packedMdatEnds,
    moofSizes: packedMoofSizes,
    byteSize: packed.byteLength + indexEntryOverheadBytes,
  }
}

async function loadCachedMp4Index(
  handle: FileHandle,
  fileSize: number,
  cacheKey?: CachedMp4CacheKey,
): Promise<CachedMp4Index | null> {
  if (!cacheKey) return buildCachedMp4Index(handle, fileSize)
  const key = serializeCacheKey(cacheKey)
  const cached = getCachedIndex(key)
  if (cached) return cached

  const existing = indexInFlight.get(key)
  if (existing) {
    try {
      return await existing
    } catch {
      // If the leading caller's file handle failed, retry independently with our own handle.
    }
  }

  const startEpoch = indexCacheEpoch
  const work = buildCachedMp4Index(handle, fileSize).then((index) => {
    if (index && indexCacheEpoch === startEpoch) putCachedIndex(key, index)
    return index
  }).finally(() => {
    if (indexInFlight.get(key) === work) indexInFlight.delete(key)
  })
  indexInFlight.set(key, work)
  return work
}

function selectSeekPlan(index: CachedMp4Index, options: CachedMp4SeekOptions): CachedMp4SeekPlan | null {
  const { outputRate, targetFrame, prerollFrames, subtractPriming } = options
  if (outputRate <= 0 || index.count === 0) return null
  const targetCodedFrame = Math.max(0, targetFrame - prerollFrames + subtractPriming)
  const frameAt = (i: number) => Math.round(index.baseTicks[i]! * outputRate / index.timescale)

  let chosenIndex = -1
  if (index.monotonic) {
    const firstFrame = frameAt(0)
    if (!Number.isSafeInteger(firstFrame)) return null
    if (firstFrame > targetCodedFrame) {
      chosenIndex = 0
    } else {
      let lo = 0
      let hi = index.count - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        const frame = frameAt(mid)
        if (!Number.isSafeInteger(frame)) return null
        if (frame <= targetCodedFrame) lo = mid
        else hi = mid - 1
      }
      chosenIndex = lo
    }
  } else {
    for (let i = 0; i < index.count; i++) {
      const frame = frameAt(i)
      if (!Number.isSafeInteger(frame)) return null
      if (frame <= targetCodedFrame) {
        chosenIndex = i
      } else if (chosenIndex >= 0) {
        break
      } else {
        chosenIndex = i
        break
      }
    }
  }
  if (chosenIndex < 0) return null

  const chosenFrame = frameAt(chosenIndex)
  if (!Number.isSafeInteger(chosenFrame)) return null
  const startFrame = chosenFrame - subtractPriming
  if (startFrame <= 0) {
    if (index.baseTicks[0]! !== 0) return null
    return { initEnd: index.initEnd, fragmentOffset: index.offsets[0]!, baseTicks: 0n, startFrame: 0 }
  }
  return {
    initEnd: index.initEnd,
    fragmentOffset: index.offsets[chosenIndex]!,
    baseTicks: BigInt(index.baseTicks[chosenIndex]!),
    startFrame,
  }
}

/**
 * Resolves a cached fragmented MP4 seek target to the latest fragment at or before the
 * requested start position. Builds a compact fragment index using buffered 256 KiB reads
 * and caches it by `(path, size, mtimeMs)` when `cacheKey` is supplied, using binary search
 * for subsequent seeks. Returns null when the file is not a cleanly sliceable fMP4.
 */
export async function planCachedMp4Seek(
  handle: FileHandle,
  fileSize: number,
  options: CachedMp4SeekOptions,
): Promise<CachedMp4SeekPlan | null> {
  if (fileSize < headerSize || options.outputRate <= 0) return null
  const index = await loadCachedMp4Index(handle, fileSize, options.cacheKey)
  if (!index) return null
  return selectSeekPlan(index, options)
}

async function* readRangeChunks(handle: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
  let position = start
  while (position < end) {
    const length = Math.min(streamChunkBytes, end - position)
    const buffer = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(buffer, 0, length, position)
    if (bytesRead === 0) throw new Error('Unexpected EOF while streaming cached MP4')
    position += bytesRead
    yield bytesRead === length ? buffer : buffer.subarray(0, bytesRead)
  }
}

function* yieldSlices(buffer: Buffer, start: number, end: number): Generator<Buffer> {
  for (let offset = start; offset < end; offset += streamChunkBytes) {
    const sliceEnd = Math.min(offset + streamChunkBytes, end)
    yield offset === 0 && sliceEnd === buffer.length ? buffer : buffer.subarray(offset, sliceEnd)
  }
}

/**
 * Streams a cached fMP4 starting from `plan.fragmentOffset`: emits the init segment
 * `[0, plan.initEnd)`, then reads sequentially in 256 KiB windows, rebasing each `moof`
 * `tfdt` by `-plan.baseTicks` in-place while skipping `mfra`/`sidx` boxes and preserving
 * backpressure in 64 KiB output slices. Always closes `handle`.
 */
export function streamRebasedMp4(handle: FileHandle, fileSize: number, plan: CachedMp4SeekPlan): Readable {
  let started = false
  let closePromise: Promise<void> | undefined
  const close = () => {
    closePromise ??= handle.close().catch(() => {})
    return closePromise
  }
  async function* generate(): AsyncGenerator<Buffer> {
    started = true
    try {
      yield* readRangeChunks(handle, 0, plan.initEnd)
      let offset = plan.fragmentOffset
      let passthroughEnd = offset
      while (offset < fileSize) {
        const winStart = offset
        const readLength = Math.min(streamReadBufferBytes, fileSize - winStart)
        const win = await readExact(handle, winStart, readLength)
        if (!win) throw new Error('Unexpected EOF while streaming cached MP4')
        const winEnd = winStart + readLength
        let emitStart = winStart
        if (passthroughEnd > offset) {
          offset = Math.min(passthroughEnd, winEnd)
        }
        while (offset < winEnd) {
          if (offset + headerSize > fileSize) throw new Error('Corrupt MP4 box while streaming cached seek')
          if (offset + headerSize > winEnd) break
          const rel = offset - winStart
          const rawSize = win.readUInt32BE(rel)
          const type = win.readUInt32BE(rel + 4)
          let bodyOffset = offset + headerSize
          let boxEnd: number
          if (rawSize === 1) {
            if (offset + 16 > fileSize) throw new Error('Corrupt MP4 box while streaming cached seek')
            if (offset + 16 > winEnd) break
            const large = Number(win.readBigUInt64BE(rel + headerSize))
            if (!Number.isSafeInteger(large) || large < 16 || offset + large > fileSize) {
              throw new Error('Corrupt MP4 box while streaming cached seek')
            }
            bodyOffset = offset + 16
            boxEnd = offset + large
          } else if (rawSize === 0) {
            boxEnd = fileSize
          } else {
            if (rawSize < headerSize || offset + rawSize > fileSize) {
              throw new Error('Corrupt MP4 box while streaming cached seek')
            }
            boxEnd = offset + rawSize
          }

          if (type === MOOF) {
            const moofSize = boxEnd - offset
            if (moofSize > maxMoofSize) throw new Error('Oversized MP4 fragment while streaming cached seek')
            if (boxEnd <= winEnd) {
              const moofSlice = win.subarray(rel, boxEnd - winStart)
              if (!rebaseMoofTfdt(moofSlice, plan.baseTicks, bodyOffset - offset)) {
                throw new Error('Could not rebase MP4 fragment decode time')
              }
              offset = boxEnd
            } else if (moofSize > streamReadBufferBytes) {
              if (offset > emitStart) yield* yieldSlices(win, emitStart - winStart, offset - winStart)
              const moof = await readExact(handle, offset, moofSize)
              if (!moof) throw new Error('Unexpected EOF while streaming cached MP4')
              if (!rebaseMoofTfdt(moof, plan.baseTicks, bodyOffset - offset)) {
                throw new Error('Could not rebase MP4 fragment decode time')
              }
              yield* yieldSlices(moof, 0, moof.length)
              offset = boxEnd
              emitStart = offset
              break
            } else {
              // Straddles the window boundary; flush prior bytes and re-read from this box.
              break
            }
          } else if (type === MFRA || type === SIDX) {
            // Skip index boxes whose byte offsets or timestamps refer to the unsliced file.
            if (offset > emitStart) yield* yieldSlices(win, emitStart - winStart, offset - winStart)
            offset = boxEnd
            emitStart = offset
            if (offset >= winEnd) break
          } else if (boxEnd <= winEnd) {
            offset = boxEnd
          } else {
            passthroughEnd = boxEnd
            offset = winEnd
          }
        }
        if (offset > emitStart) yield* yieldSlices(win, emitStart - winStart, offset - winStart)
      }
    } finally {
      await close()
    }
  }
  const stream = Readable.from(generate(), { objectMode: false, highWaterMark: streamChunkBytes })
  stream.once('close', () => {
    if (!started) void close()
  })
  return stream
}
