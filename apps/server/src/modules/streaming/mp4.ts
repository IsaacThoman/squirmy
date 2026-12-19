import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'

const headerSize = 8
const maxMoofSize = 1024 * 1024
const maxMoovSize = 4 * 1024 * 1024
const writeCoalesceBytes = 64 * 1024
const streamChunkBytes = 64 * 1024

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

type TopBox = { type: string; offset: number; bodyOffset: number; end: number }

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

async function readTopBox(handle: FileHandle, offset: number, fileSize: number): Promise<TopBox | null> {
  if (offset >= fileSize || offset + headerSize > fileSize) return null
  const head = await readExact(handle, offset, headerSize)
  if (!head) return null
  const rawSize = head.readUInt32BE(0)
  const type = head.toString('ascii', 4, 8)
  if (rawSize === 1) {
    if (offset + 16 > fileSize) return null
    const ext = await readExact(handle, offset + headerSize, 8)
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
 * `base_data_offset` (which would break when slicing from mid-file).
 */
function parseMoofTfdt(moof: Buffer, bodyStart: number): MoofTfdt | null {
  try {
    const trafs = [...boxes(moof, bodyStart, moof.length)].filter(({ type }) => type === 'traf')
    if (trafs.length !== 1) return null
    const children = [...boxes(moof, trafs[0]!.offset, trafs[0]!.end)]
    const tfhd = children.find(({ type }) => type === 'tfhd')
    const tfdt = children.find(({ type }) => type === 'tfdt')
    if (!tfhd || !tfdt || tfhd.end - tfhd.offset < 8) return null
    const tfhdFlags = moof.readUInt32BE(tfhd.offset) & 0xffffff
    if ((tfhdFlags & 0x000001) !== 0) return null
    if (tfdt.end - tfdt.offset < 8) return null
    const version = moof[tfdt.offset]
    if (version === 0) {
      return { decodeTime: BigInt(moof.readUInt32BE(tfdt.offset + 4)), valueOffset: tfdt.offset + 4, is64: false }
    }
    if (version === 1 && tfdt.end - tfdt.offset >= 12) {
      return { decodeTime: moof.readBigUInt64BE(tfdt.offset + 4), valueOffset: tfdt.offset + 4, is64: true }
    }
    return null
  } catch {
    return null
  }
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
}

/**
 * Inspects a cached fragmented MP4 on disk (reading only `moov` and `moof` boxes up to the
 * seek target, skipping `mdat` payloads) and picks the latest fragment at or before the
 * requested start position. Returns null when the file is not a cleanly sliceable fMP4.
 */
export async function planCachedMp4Seek(
  handle: FileHandle,
  fileSize: number,
  options: CachedMp4SeekOptions,
): Promise<CachedMp4SeekPlan | null> {
  const { outputRate, targetFrame, prerollFrames, subtractPriming } = options
  if (fileSize < headerSize || outputRate <= 0) return null

  let offset = 0
  let moov: TopBox | undefined
  while (!moov) {
    const box = await readTopBox(handle, offset, fileSize)
    if (!box) return null
    if (box.type === 'ftyp' || box.type === 'free' || box.type === 'skip' || box.type === 'styp') {
      offset = box.end
    } else if (box.type === 'moov') {
      moov = box
    } else {
      return null
    }
  }
  const moovBodySize = moov.end - moov.bodyOffset
  if (moovBodySize <= 0 || moovBodySize > maxMoovSize) return null
  const moovBody = await readExact(handle, moov.bodyOffset, moovBodySize)
  if (!moovBody) return null
  const timescale = parseMoovTimescale(moovBody)
  if (!timescale) return null

  const initEnd = moov.end
  const targetCodedFrame = Math.max(0, targetFrame - prerollFrames + subtractPriming)
  let firstFragment: { offset: number; baseTicks: bigint; frame: number } | undefined
  let chosen: { offset: number; baseTicks: bigint; frame: number } | undefined

  offset = initEnd
  while (offset < fileSize) {
    const box = await readTopBox(handle, offset, fileSize)
    if (!box) return null
    if (box.type === 'moof') {
      const moofSize = box.end - box.offset
      if (moofSize > maxMoofSize) return null
      const moof = await readExact(handle, box.offset, moofSize)
      if (!moof) return null
      const tfdt = parseMoofTfdt(moof, box.bodyOffset - box.offset)
      if (!tfdt) return null
      const decodeNumber = Number(tfdt.decodeTime)
      if (!Number.isSafeInteger(decodeNumber)) return null
      const frame = Math.round(decodeNumber * outputRate / timescale)
      if (!Number.isSafeInteger(frame)) return null
      // Confirm the fragment's mdat is present and not truncated.
      const next = await readTopBox(handle, box.end, fileSize)
      if (!next || next.type !== 'mdat') return null
      const candidate = { offset: box.offset, baseTicks: tfdt.decodeTime, frame }
      firstFragment ??= candidate
      if (frame <= targetCodedFrame) {
        chosen = candidate
      } else if (chosen) {
        break
      } else {
        chosen = candidate
        break
      }
      offset = next.end
      continue
    }
    if (box.type === 'mfra') break
    offset = box.end
  }
  if (!chosen || !firstFragment) return null

  const startFrame = chosen.frame - subtractPriming
  if (startFrame <= 0) {
    if (firstFragment.baseTicks !== 0n) return null
    return { initEnd, fragmentOffset: firstFragment.offset, baseTicks: 0n, startFrame: 0 }
  }
  return { initEnd, fragmentOffset: chosen.offset, baseTicks: chosen.baseTicks, startFrame }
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

/**
 * Streams a cached fMP4 starting from `plan.fragmentOffset`: emits the init segment
 * `[0, plan.initEnd)`, then each remaining `moof` (with `tfdt` rebased by `-plan.baseTicks`)
 * and its `mdat` payload directly from disk. Always closes `handle`.
 */
export function streamRebasedMp4(handle: FileHandle, fileSize: number, plan: CachedMp4SeekPlan): Readable {
  let started = false
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    void handle.close().catch(() => {})
  }
  async function* generate(): AsyncGenerator<Buffer> {
    started = true
    try {
      yield* readRangeChunks(handle, 0, plan.initEnd)
      let offset = plan.fragmentOffset
      while (offset < fileSize) {
        const box = await readTopBox(handle, offset, fileSize)
        if (!box) throw new Error('Corrupt MP4 box while streaming cached seek')
        if (box.type === 'moof') {
          const moofSize = box.end - box.offset
          if (moofSize > maxMoofSize) throw new Error('Oversized MP4 fragment while streaming cached seek')
          const moof = await readExact(handle, box.offset, moofSize)
          if (!moof || !rebaseMoofTfdt(moof, plan.baseTicks, box.bodyOffset - box.offset)) {
            throw new Error('Could not rebase MP4 fragment decode time')
          }
          yield moof
        } else if (box.type === 'mfra' || box.type === 'sidx') {
          // Skip index boxes whose byte offsets or timestamps refer to the unsliced file.
        } else {
          yield* readRangeChunks(handle, box.offset, box.end)
        }
        offset = box.end
      }
    } finally {
      close()
    }
  }
  const stream = Readable.from(generate())
  stream.once('close', () => {
    if (!started) close()
  })
  return stream
}
