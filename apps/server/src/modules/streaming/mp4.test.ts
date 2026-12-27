import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { addAbortSignal, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  clearCachedMp4IndexCache,
  getCachedMp4IndexCacheStats,
  planCachedMp4Seek,
  rebaseMoofTfdt,
  setCachedMp4IndexCacheLimits,
  streamRebasedMp4,
  type CachedMp4SeekPlan,
} from './mp4.js'

function box(type: string, body: Buffer, options: { extended?: boolean; toEof?: boolean } = {}): Buffer {
  if (options.toEof) {
    const out = Buffer.alloc(8 + body.length)
    out.writeUInt32BE(0, 0)
    out.write(type, 4, 4, 'ascii')
    body.copy(out, 8)
    return out
  }
  if (options.extended) {
    const total = 16 + body.length
    const out = Buffer.alloc(total)
    out.writeUInt32BE(1, 0)
    out.write(type, 4, 4, 'ascii')
    out.writeBigUInt64BE(BigInt(total), 8)
    body.copy(out, 16)
    return out
  }
  const total = 8 + body.length
  const out = Buffer.alloc(total)
  out.writeUInt32BE(total, 0)
  out.write(type, 4, 4, 'ascii')
  body.copy(out, 8)
  return out
}

function makeMoov(timescale: number, options: { mvex?: boolean; mdhdVersion?: 0 | 1; extended?: boolean } = {}): Buffer {
  const version = options.mdhdVersion ?? 0
  const mdhdBody = Buffer.alloc(version === 0 ? 24 : 32)
  mdhdBody[0] = version
  if (version === 0) mdhdBody.writeUInt32BE(timescale, 12)
  else mdhdBody.writeUInt32BE(timescale, 20)
  const trak = box('trak', box('mdia', box('mdhd', mdhdBody)))
  const children = options.mvex === false ? [trak] : [trak, box('mvex', Buffer.alloc(8))]
  return box('moov', Buffer.concat(children), { extended: options.extended })
}

type FragSpec = {
  decodeTime: bigint
  payload: Buffer
  tfdtVersion?: 0 | 1
  tfhdFlags?: number
  extendedMoof?: boolean
  extendedMdat?: boolean
  mdatToEof?: boolean
  padMoofBytes?: number
  extraTraf?: boolean
  beforeBox?: Buffer
}

function makeMoof(spec: FragSpec): Buffer {
  const tfhdBody = Buffer.alloc(8)
  tfhdBody.writeUInt32BE(spec.tfhdFlags ?? 0x020000, 0)
  tfhdBody.writeUInt32BE(1, 4)

  const version = spec.tfdtVersion ?? (spec.decodeTime > 0xffffffffn ? 1 : 0)
  const tfdtBody = Buffer.alloc(version === 1 ? 12 : 8)
  tfdtBody[0] = version
  if (version === 1) tfdtBody.writeBigUInt64BE(spec.decodeTime, 4)
  else tfdtBody.writeUInt32BE(Number(spec.decodeTime), 4)

  const traf = box('traf', Buffer.concat([box('tfhd', tfhdBody), box('tfdt', tfdtBody)]))
  const children: Buffer[] = [box('mfhd', Buffer.alloc(8)), traf]
  if (spec.extraTraf) children.push(traf)
  if (spec.padMoofBytes) children.push(box('free', Buffer.alloc(spec.padMoofBytes)))
  return box('moof', Buffer.concat(children), { extended: spec.extendedMoof })
}

function buildFmp4(
  timescale: number,
  fragments: FragSpec[],
  options: { leadingFree?: number; trailingMfra?: boolean; moovOptions?: Parameters<typeof makeMoov>[1] } = {},
): Buffer {
  const parts: Buffer[] = [box('ftyp', Buffer.from('isom\x00\x00\x02\x00isomiso6'))]
  if (options.leadingFree) parts.push(box('free', Buffer.alloc(options.leadingFree)))
  parts.push(makeMoov(timescale, options.moovOptions))
  for (const frag of fragments) {
    if (frag.beforeBox) parts.push(frag.beforeBox)
    parts.push(makeMoof(frag))
    parts.push(box('mdat', frag.payload, { extended: frag.extendedMdat, toEof: frag.mdatToEof }))
  }
  if (options.trailingMfra) parts.push(box('mfra', Buffer.alloc(32, 0xaa)))
  return Buffer.concat(parts)
}

/** Reference in-memory rebaser used to assert byte-for-byte parity with `streamRebasedMp4`. */
function referenceRebase(file: Buffer, plan: CachedMp4SeekPlan): Buffer {
  const out: Buffer[] = [file.subarray(0, plan.initEnd)]
  let offset = plan.fragmentOffset
  while (offset < file.length) {
    const rawSize = file.readUInt32BE(offset)
    const type = file.toString('ascii', offset + 4, offset + 8)
    let bodyStart = 8
    let end: number
    if (rawSize === 1) {
      bodyStart = 16
      end = offset + Number(file.readBigUInt64BE(offset + 8))
    } else if (rawSize === 0) {
      end = file.length
    } else {
      end = offset + rawSize
    }
    if (type === 'moof') {
      const copy = Buffer.from(file.subarray(offset, end))
      expect(rebaseMoofTfdt(copy, plan.baseTicks, bodyStart)).toBe(true)
      out.push(copy)
    } else if (type !== 'mfra' && type !== 'sidx') {
      out.push(file.subarray(offset, end))
    }
    offset = end
  }
  return Buffer.concat(out)
}

async function drain(stream: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function spyReads(handle: Awaited<ReturnType<typeof open>>) {
  let reads = 0
  const original = handle.read.bind(handle)
  ;(handle as unknown as { read: typeof handle.read }).read = (async (...args: Parameters<typeof handle.read>) => {
    reads++
    return original(...args)
  }) as typeof handle.read
  return () => reads
}

describe('cached fMP4 seek indexing and streaming', () => {
  let dir: string

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'squirmy-mp4-unit-'))
  })

  afterEach(() => {
    setCachedMp4IndexCacheLimits(null)
    clearCachedMp4IndexCache()
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('matches reference seek plans and rebased bytes across window boundaries, sidx, mfra, and rate scaling', async () => {
    // 60 fragments x ~14 KiB (~840 KiB) spans multiple 256 KiB read buffers.
    const timescale = 48_000
    const stepTicks = 24_000n // 500 ms
    const fragments: FragSpec[] = Array.from({ length: 60 }, (_, i) => {
      const payload = Buffer.alloc(14_000 + (i % 7) * 113, (i + 1) & 0xff)
      return {
        decodeTime: BigInt(i) * stepTicks,
        payload,
        beforeBox: i % 10 === 5 ? box('sidx', Buffer.alloc(48, 0x55)) : undefined,
      }
    })
    const bytes = buildFmp4(timescale, fragments, { leadingFree: 64, trailingMfra: true })
    const filePath = path.join(dir, 'multi-window.mp4')
    await writeFile(filePath, bytes)
    const info = await stat(filePath)

    const cases = [
      { outputRate: 48_000, targetFrame: 0, prerollFrames: 3840, subtractPriming: 0, expectedIdx: 0 },
      { outputRate: 48_000, targetFrame: 1000, prerollFrames: 3840, subtractPriming: 0, expectedIdx: 0 },
      { outputRate: 48_000, targetFrame: 24_000 * 10, prerollFrames: 0, subtractPriming: 0, expectedIdx: 10 },
      { outputRate: 48_000, targetFrame: 24_000 * 10 - 1, prerollFrames: 0, subtractPriming: 0, expectedIdx: 9 },
      { outputRate: 48_000, targetFrame: 24_000 * 30 + 1234, prerollFrames: 3840, subtractPriming: 0, expectedIdx: 29 },
      { outputRate: 48_000, targetFrame: 24_000 * 55, prerollFrames: 0, subtractPriming: 1024, expectedIdx: 55 },
      { outputRate: 48_000, targetFrame: 24_000 * 999, prerollFrames: 0, subtractPriming: 0, expectedIdx: 59 },
      { outputRate: 44_100, targetFrame: Math.round(24_000 * 25 * 44_100 / 48_000), prerollFrames: 0, subtractPriming: 0, expectedIdx: 25 },
    ]

    for (const c of cases) {
      const handle = await open(filePath, 'r')
      const plan = await planCachedMp4Seek(handle, info.size, {
        outputRate: c.outputRate,
        targetFrame: c.targetFrame,
        prerollFrames: c.prerollFrames,
        subtractPriming: c.subtractPriming,
        cacheKey: { path: filePath, size: info.size, mtimeMs: info.mtimeMs },
      })
      expect(plan).not.toBeNull()
      const expectedBase = BigInt(c.expectedIdx) * stepTicks
      expect(plan!.baseTicks).toBe(expectedBase)
      const expectedFrame = Math.round(Number(expectedBase) * c.outputRate / timescale) - c.subtractPriming
      expect(plan!.startFrame).toBe(expectedFrame <= 0 ? 0 : expectedFrame)

      const streamed = await drain(streamRebasedMp4(handle, info.size, plan!))
      const expected = referenceRebase(bytes, plan!)
      expect(streamed.equals(expected)).toBe(true)
      expect(streamed.includes(Buffer.from('mfra'))).toBe(false)
      expect(streamed.includes(Buffer.from('sidx'))).toBe(false)
    }
  })

  it('caches parsed indexes with zero warm reads and invalidates on mtime or size changes', async () => {
    const fragments: FragSpec[] = Array.from({ length: 40 }, (_, i) => ({
      decodeTime: BigInt(i) * 24_000n,
      payload: Buffer.alloc(10_000, i & 0xff),
    }))
    const filePath = path.join(dir, 'cache-key.mp4')
    await writeFile(filePath, buildFmp4(48_000, fragments))
    const info = await stat(filePath)

    // Cold seek reads in 256 KiB windows (far fewer than 40 * 3 = 120 reads).
    const h1 = await open(filePath, 'r')
    const r1 = spyReads(h1)
    const p1 = await planCachedMp4Seek(h1, info.size, {
      outputRate: 48_000, targetFrame: 24_000 * 30, prerollFrames: 0, subtractPriming: 0,
      cacheKey: { path: filePath, size: info.size, mtimeMs: info.mtimeMs },
    })
    await h1.close()
    expect(p1?.baseTicks).toBe(24_000n * 30n)
    expect(r1()).toBeLessThanOrEqual(4)
    expect(getCachedMp4IndexCacheStats().entries).toBe(1)

    // Warm seek performs zero disk reads.
    const h2 = await open(filePath, 'r')
    const r2 = spyReads(h2)
    const p2 = await planCachedMp4Seek(h2, info.size, {
      outputRate: 48_000, targetFrame: 24_000 * 12, prerollFrames: 0, subtractPriming: 0,
      cacheKey: { path: filePath, size: info.size, mtimeMs: info.mtimeMs },
    })
    await h2.close()
    expect(p2?.baseTicks).toBe(24_000n * 12n)
    expect(r2()).toBe(0)

    // mtimeMs change misses cache and re-indexes.
    const h3 = await open(filePath, 'r')
    const r3 = spyReads(h3)
    await planCachedMp4Seek(h3, info.size, {
      outputRate: 48_000, targetFrame: 24_000 * 12, prerollFrames: 0, subtractPriming: 0,
      cacheKey: { path: filePath, size: info.size, mtimeMs: info.mtimeMs + 1 },
    })
    await h3.close()
    expect(r3()).toBeGreaterThan(0)
    expect(getCachedMp4IndexCacheStats().entries).toBe(2)

    // size change misses cache and re-indexes (write an extended file with 41 fragments).
    const extended = buildFmp4(48_000, [...fragments, { decodeTime: 40n * 24_000n, payload: Buffer.alloc(10_000, 99) }])
    await writeFile(filePath, extended)
    const info2 = await stat(filePath)
    expect(info2.size).not.toBe(info.size)
    const h4 = await open(filePath, 'r')
    const r4 = spyReads(h4)
    const p4 = await planCachedMp4Seek(h4, info2.size, {
      outputRate: 48_000, targetFrame: 24_000 * 40, prerollFrames: 0, subtractPriming: 0,
      cacheKey: { path: filePath, size: info2.size, mtimeMs: info.mtimeMs },
    })
    await h4.close()
    expect(r4()).toBeGreaterThan(0)
    expect(p4?.baseTicks).toBe(40n * 24_000n)

    clearCachedMp4IndexCache()
    expect(getCachedMp4IndexCacheStats()).toMatchObject({ entries: 0, bytes: 0 })
  })

  it('enforces bounded LRU eviction by both entry count and byte budget', async () => {
    const filePath = path.join(dir, 'lru.mp4')
    const bytes = buildFmp4(48_000, Array.from({ length: 20 }, (_, i) => ({
      decodeTime: BigInt(i) * 24_000n,
      payload: Buffer.alloc(1024, i),
    })))
    await writeFile(filePath, bytes)
    const info = await stat(filePath)
    const handle = await open(filePath, 'r')
    try {
      setCachedMp4IndexCacheLimits({ maxEntries: 2, maxBytes: 1024 * 1024 })
      const seek = (name: string) => planCachedMp4Seek(handle, info.size, {
        outputRate: 48_000, targetFrame: 24_000 * 5, prerollFrames: 0, subtractPriming: 0,
        cacheKey: { path: name, size: info.size, mtimeMs: info.mtimeMs },
      })
      await seek('a')
      await seek('b')
      // Promote 'a' to MRU so 'b' is evicted when 'c' arrives.
      await seek('a')
      await seek('c')
      expect(getCachedMp4IndexCacheStats().entries).toBe(2)

      const reads = spyReads(handle)
      await seek('a')
      expect(reads()).toBe(0)
      await seek('c')
      expect(reads()).toBe(0)
      await seek('b')
      expect(reads()).toBeGreaterThan(0)

      // Byte budget eviction: each 20-fragment entry is 20 * 28 + 256 = 816 bytes.
      clearCachedMp4IndexCache()
      setCachedMp4IndexCacheLimits({ maxEntries: 100, maxBytes: 1700 })
      for (let i = 0; i < 6; i++) await seek(`budget-${i}`)
      const stats = getCachedMp4IndexCacheStats()
      expect(stats.entries).toBe(2)
      expect(stats.bytes).toBeLessThanOrEqual(1700)

      // Single entry larger than maxBytes is not cached but still plans cleanly.
      setCachedMp4IndexCacheLimits({ maxEntries: 100, maxBytes: 100 })
      expect(getCachedMp4IndexCacheStats()).toMatchObject({ entries: 0, bytes: 0 })
      const uncached = await seek('too-big')
      expect(uncached?.baseTicks).toBe(24_000n * 5n)
      expect(getCachedMp4IndexCacheStats()).toMatchObject({ entries: 0, bytes: 0 })
    } finally {
      await handle.close()
    }
  })

  it('handles 64-bit box sizes, 64-bit tfdt timestamps, oversized boxes, and EOF-sized mdat', async () => {
    const baseOffset = 5_000_000_000n // > 2^32, forces version-1 64-bit tfdt
    const fragments: FragSpec[] = [
      { decodeTime: baseOffset, payload: Buffer.alloc(300_000, 0x11), extendedMoof: true, extendedMdat: true, tfdtVersion: 1 },
      { decodeTime: baseOffset + 24_000n, payload: Buffer.alloc(300_000, 0x22), padMoofBytes: 270_000, tfdtVersion: 1 },
      { decodeTime: baseOffset + 48_000n, payload: Buffer.alloc(12_000, 0x33), mdatToEof: true, tfdtVersion: 1 },
    ]
    const bytes = buildFmp4(48_000, fragments, { moovOptions: { mdhdVersion: 1, extended: true } })
    const filePath = path.join(dir, 'extended-64bit.mp4')
    await writeFile(filePath, bytes)
    const info = await stat(filePath)

    const handle = await open(filePath, 'r')
    const plan = await planCachedMp4Seek(handle, info.size, {
      outputRate: 48_000,
      targetFrame: Number(baseOffset + 24_000n),
      prerollFrames: 0,
      subtractPriming: 0,
      cacheKey: { path: filePath, size: info.size, mtimeMs: info.mtimeMs },
    })
    expect(plan).not.toBeNull()
    expect(plan!.baseTicks).toBe(baseOffset + 24_000n)
    const streamed = await drain(streamRebasedMp4(handle, info.size, plan!))
    expect(streamed.equals(referenceRebase(bytes, plan!))).toBe(true)
  })

  it('streams byte-identically when a moof box header or body straddles the 256 KiB read window', async () => {
    // Engineer offsets so fragment 2's moof header crosses 256 KiB from fragment 1's start.
    const moofProbe = makeMoof({ decodeTime: 0n, payload: Buffer.alloc(0) })
    const mdat1PayloadLen = 256 * 1024 - moofProbe.length - 8 - 4 // puts moof2 header at winEnd - 4
    const fragments: FragSpec[] = [
      { decodeTime: 0n, payload: Buffer.alloc(1024, 0x01) },
      { decodeTime: 24_000n, payload: Buffer.alloc(mdat1PayloadLen, 0x02) },
      { decodeTime: 48_000n, payload: Buffer.alloc(4096, 0x03) },
      { decodeTime: 72_000n, payload: Buffer.alloc(4096, 0x04) },
    ]
    const bytes = buildFmp4(48_000, fragments)
    const filePath = path.join(dir, 'straddle.mp4')
    await writeFile(filePath, bytes)
    const info = await stat(filePath)

    const handle = await open(filePath, 'r')
    const plan = await planCachedMp4Seek(handle, info.size, {
      outputRate: 48_000, targetFrame: 24_000, prerollFrames: 0, subtractPriming: 0,
    })
    expect(plan?.baseTicks).toBe(24_000n)
    const streamed = await drain(streamRebasedMp4(handle, info.size, plan!))
    expect(streamed.equals(referenceRebase(bytes, plan!))).toBe(true)
  })

  it('rejects malformed, non-fragmented, truncated, and unsliceable files cleanly', async () => {
    const badFiles: [string, Buffer][] = [
      ['empty', Buffer.alloc(0)],
      ['too-short', Buffer.from('ftyp')],
      ['garbage', Buffer.from('not an mp4 file at all')],
      ['no-mvex', buildFmp4(48_000, [{ decodeTime: 0n, payload: Buffer.alloc(32) }], { moovOptions: { mvex: false } })],
      ['no-fragments', buildFmp4(48_000, [])],
      ['base-data-offset', buildFmp4(48_000, [{ decodeTime: 0n, payload: Buffer.alloc(32), tfhdFlags: 0x000001 }])],
      ['multi-traf', buildFmp4(48_000, [{ decodeTime: 0n, payload: Buffer.alloc(32), extraTraf: true }])],
      ['unsafe-tfdt', buildFmp4(48_000, [{ decodeTime: 1n << 55n, payload: Buffer.alloc(32), tfdtVersion: 1 }])],
      ['missing-mdat', Buffer.concat([box('ftyp', Buffer.alloc(12)), makeMoov(48_000), makeMoof({ decodeTime: 0n, payload: Buffer.alloc(0) })])],
      ['truncated-mdat', buildFmp4(48_000, [{ decodeTime: 0n, payload: Buffer.alloc(100) }]).subarray(0, -10)],
      ['bad-largesize', (() => {
        const prefix = Buffer.concat([box('ftyp', Buffer.alloc(12)), makeMoov(48_000)])
        const bad = Buffer.alloc(16)
        bad.writeUInt32BE(1, 0)
        bad.write('moof', 4, 4, 'ascii')
        bad.writeBigUInt64BE(8n, 8) // < 16 is invalid
        return Buffer.concat([prefix, bad])
      })()],
    ]

    for (const [name, content] of badFiles) {
      const filePath = path.join(dir, `bad-${name}.mp4`)
      await writeFile(filePath, content)
      const handle = await open(filePath, 'r')
      try {
        const plan = await planCachedMp4Seek(handle, content.length, {
          outputRate: 48_000, targetFrame: 0, prerollFrames: 0, subtractPriming: 0,
        })
        expect(plan, name).toBeNull()
      } finally {
        await handle.close()
      }
    }

    // First fragment with non-zero baseTicks when startFrame <= 0 returns null.
    const nonZeroFirst = buildFmp4(48_000, [{ decodeTime: 500n, payload: Buffer.alloc(32) }])
    const nzPath = path.join(dir, 'nonzero-first.mp4')
    await writeFile(nzPath, nonZeroFirst)
    const nzHandle = await open(nzPath, 'r')
    try {
      const plan = await planCachedMp4Seek(nzHandle, nonZeroFirst.length, {
        outputRate: 48_000, targetFrame: 0, prerollFrames: 0, subtractPriming: 1024,
      })
      expect(plan).toBeNull()
    } finally {
      await nzHandle.close()
    }
  })

  it('preserves linear-scan parity on non-monotonic fragment decode times', async () => {
    const fragments: FragSpec[] = [
      { decodeTime: 0n, payload: Buffer.alloc(64, 1) },
      { decodeTime: 48_000n, payload: Buffer.alloc(64, 2) },
      { decodeTime: 24_000n, payload: Buffer.alloc(64, 3) },
    ]
    const bytes = buildFmp4(48_000, fragments)
    const filePath = path.join(dir, 'non-monotonic.mp4')
    await writeFile(filePath, bytes)
    const handle = await open(filePath, 'r')
    try {
      const plan = await planCachedMp4Seek(handle, bytes.length, {
        outputRate: 48_000, targetFrame: 30_000, prerollFrames: 0, subtractPriming: 0,
      })
      // Linear scan picks fragment 0 (0 <= 30000), then stops at fragment 1 (48000 > 30000).
      expect(plan?.baseTicks).toBe(0n)
    } finally {
      await handle.close()
    }
  })

  it('coalesces concurrent cold seeks on the same file and recovers if the first handle errors', async () => {
    const fragments: FragSpec[] = Array.from({ length: 60 }, (_, i) => ({
      decodeTime: BigInt(i) * 24_000n,
      payload: Buffer.alloc(12_000, i & 0xff),
    }))
    const bytes = buildFmp4(48_000, fragments)
    const filePath = path.join(dir, 'concurrent.mp4')
    await writeFile(filePath, bytes)
    const info = await stat(filePath)
    const cacheKey = { path: filePath, size: info.size, mtimeMs: info.mtimeMs }

    const handles = await Promise.all(Array.from({ length: 16 }, () => open(filePath, 'r')))
    const readCounters = handles.map(spyReads)
    try {
      const plans = await Promise.all(handles.map((h, i) => planCachedMp4Seek(h, info.size, {
        outputRate: 48_000, targetFrame: 24_000 * (i * 3), prerollFrames: 0, subtractPriming: 0, cacheKey,
      })))
      for (const [i, plan] of plans.entries()) {
        expect(plan?.baseTicks).toBe(BigInt(i * 3) * 24_000n)
      }
      // Only one of the 16 concurrent callers should have performed disk reads.
      const readers = readCounters.map((c) => c()).filter((n) => n > 0)
      expect(readers).toHaveLength(1)
    } finally {
      await Promise.all(handles.map((h) => h.close()))
    }

    // If the leading handle throws during cold indexing, waiting callers retry on their own handle.
    clearCachedMp4IndexCache()
    const badHandle = await open(filePath, 'r')
    const goodHandle = await open(filePath, 'r')
    const failRead = badHandle.read.bind(badHandle)
    let firstCall = true
    ;(badHandle as unknown as { read: typeof badHandle.read }).read = (async (...args: Parameters<typeof badHandle.read>) => {
      if (firstCall) {
        firstCall = false
        await new Promise((r) => setTimeout(r, 15))
        throw new Error('simulated handle failure')
      }
      return failRead(...args)
    }) as typeof badHandle.read
    try {
      const [badResult, goodResult] = await Promise.allSettled([
        planCachedMp4Seek(badHandle, info.size, {
          outputRate: 48_000, targetFrame: 24_000 * 10, prerollFrames: 0, subtractPriming: 0, cacheKey,
        }),
        planCachedMp4Seek(goodHandle, info.size, {
          outputRate: 48_000, targetFrame: 24_000 * 20, prerollFrames: 0, subtractPriming: 0, cacheKey,
        }),
      ])
      expect(badResult.status).toBe('rejected')
      expect(goodResult.status).toBe('fulfilled')
      if (goodResult.status === 'fulfilled') expect(goodResult.value?.baseTicks).toBe(24_000n * 20n)
    } finally {
      await Promise.all([badHandle.close(), goodHandle.close()])
    }
  })

  it('honors slow-consumer backpressure and closes file handles on destroy, abort, and stream errors', async () => {
    const fragments: FragSpec[] = Array.from({ length: 80 }, (_, i) => ({
      decodeTime: BigInt(i) * 24_000n,
      payload: Buffer.alloc(16_000, i & 0xff),
    }))
    const bytes = buildFmp4(48_000, fragments)
    const filePath = path.join(dir, 'backpressure.mp4')
    await writeFile(filePath, bytes)
    const info = await stat(filePath)
    const cacheKey = { path: filePath, size: info.size, mtimeMs: info.mtimeMs }

    const trackClose = (handle: Awaited<ReturnType<typeof open>>) => {
      let closed = false
      const original = handle.close.bind(handle)
      handle.close = async () => {
        closed = true
        return original()
      }
      return () => closed
    }

    // 1. Destroy before starting closes the handle.
    const hPre = await open(filePath, 'r')
    const preClosed = trackClose(hPre)
    const plan = await planCachedMp4Seek(hPre, info.size, {
      outputRate: 48_000, targetFrame: 24_000 * 2, prerollFrames: 0, subtractPriming: 0, cacheKey,
    })
    const sPre = streamRebasedMp4(hPre, info.size, plan!)
    sPre.destroy()
    await new Promise<void>((resolve) => sPre.once('close', resolve))
    expect(preClosed()).toBe(true)

    // 2. AbortSignal mid-stream closes the handle without reading the whole file.
    const hAbort = await open(filePath, 'r')
    const abortClosed = trackClose(hAbort)
    const abortReads = spyReads(hAbort)
    const ac = new AbortController()
    const sAbort = addAbortSignal(ac.signal, streamRebasedMp4(hAbort, info.size, plan!))
    let received = 0
    await expect((async () => {
      for await (const chunk of sAbort) {
        received += chunk.length
        if (received >= 64 * 1024) ac.abort(new Error('client disconnect'))
      }
    })()).rejects.toThrow()
    expect(abortClosed()).toBe(true)
    expect(abortReads()).toBeLessThan(4)

    // 3. Slow consumer exerts backpressure and closes handle when destroyed mid-write.
    const hSlow = await open(filePath, 'r')
    const slowClosed = trackClose(hSlow)
    const slowReads = spyReads(hSlow)
    const sSlow = streamRebasedMp4(hSlow, info.size, plan!)
    let slowBytes = 0
    const slowSink = new Writable({
      highWaterMark: 16 * 1024,
      write(chunk: Buffer, _enc, callback) {
        slowBytes += chunk.length
        if (slowBytes >= 128 * 1024) {
          sSlow.destroy()
          callback()
          return
        }
        setTimeout(callback, 5)
      },
    })
    await expect(pipeline(sSlow, slowSink)).rejects.toThrow()
    expect(slowClosed()).toBe(true)
    expect(slowReads()).toBeLessThan(4)

    // 4. Corrupt box mid-stream errors and closes the handle.
    const corrupt = Buffer.from(bytes)
    // Corrupt the size of a later box to zero-invalid value (size = 3) so streaming throws.
    const lastOffset = plan!.fragmentOffset + makeMoof(fragments[2]!).length + 8 + fragments[2]!.payload.length
    corrupt.writeUInt32BE(3, lastOffset)
    const corruptPath = path.join(dir, 'corrupt-midstream.mp4')
    await writeFile(corruptPath, corrupt)
    const hCorrupt = await open(corruptPath, 'r')
    const corruptClosed = trackClose(hCorrupt)
    await expect(drain(streamRebasedMp4(hCorrupt, corrupt.length, plan!))).rejects.toThrow(/Corrupt MP4 box/)
    expect(corruptClosed()).toBe(true)
  })
})
