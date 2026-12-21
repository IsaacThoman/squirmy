import { describe, expect, it } from 'vitest'
import {
  VISUALIZER_ENVELOPE_HEADER_BYTES,
  VISUALIZER_ENVELOPE_HOP_MS,
  VISUALIZER_ENVELOPE_STRIDE,
} from '@squirmy/contracts/runtime'
import {
  createTimelineSample,
  encodeEnvelopeHeader,
  VisualizerClock,
  VisualizerEnvelope,
  VisualizerMotion,
} from './visualizer-timeline.js'

function makeFrame(fill: Partial<{ band0: number; band15: number; bass: number; mid: number; high: number; onset: number; width: number; centroid: number }>) {
  const bytes = new Uint8Array(VISUALIZER_ENVELOPE_STRIDE)
  bytes[0] = Math.round((fill.band0 ?? 0) * 255)
  bytes[15] = Math.round((fill.band15 ?? 0) * 255)
  bytes[32] = Math.round((fill.bass ?? 0) * 255)
  bytes[33] = Math.round((fill.mid ?? 0) * 255)
  bytes[34] = Math.round((fill.high ?? 0) * 255)
  bytes[35] = Math.round((fill.onset ?? 0) * 255)
  bytes[38] = Math.round((fill.width ?? 0) * 255)
  bytes[39] = Math.round((fill.centroid ?? 0) * 255)
  return bytes
}

describe('VisualizerEnvelope', () => {
  it('parses progressive unaligned chunks and interpolates linearly between 20 ms hops', () => {
    const header = encodeEnvelopeHeader(60, 3)
    const f0 = makeFrame({ band0: 0, band15: 0.2, bass: 0, onset: 0, width: 0, centroid: 0.2 })
    const f1 = makeFrame({ band0: 1, band15: 0.8, bass: 1, onset: 1, width: 0.6, centroid: 0.8 })
    const f2 = makeFrame({ band0: 0.5, band15: 0.5, bass: 0.5, onset: 0, width: 1, centroid: 0.5 })
    const full = new Uint8Array(VISUALIZER_ENVELOPE_HEADER_BYTES + VISUALIZER_ENVELOPE_STRIDE * 3)
    full.set(header, 0)
    full.set(f0, 16)
    full.set(f1, 16 + 40)
    full.set(f2, 16 + 80)

    const env = new VisualizerEnvelope()
    // Feed awkward 7-byte chunks to verify progressive chunk reassembly.
    for (let i = 0; i < full.length; i += 7) {
      expect(env.append(full.subarray(i, Math.min(full.length, i + 7)))).toBe(true)
    }
    env.markComplete()
    expect(env.hopMs).toBe(VISUALIZER_ENVELOPE_HOP_MS)
    expect(env.durationMs).toBe(60)
    expect(env.frameCount).toBe(3)

    const out = createTimelineSample()
    // Halfway between frame 0 (0 ms) and frame 1 (20 ms) -> exact 0.5 blend.
    expect(env.sampleAt(10, out)).toBe(true)
    expect(out.sub).toBeCloseTo(0.5, 2)
    expect(out.vocal).toBeCloseTo(0.5, 2)
    expect(out.bass).toBeCloseTo(0.5, 2)
    expect(out.onset).toBeCloseTo(0.5, 2)
    expect(out.width).toBeCloseTo(0.3, 2)
    expect(out.centroid).toBeCloseTo(0.5, 2)
  })

  it('rejects invalid magic headers and blends crossfade envelopes cleanly', () => {
    const bad = new VisualizerEnvelope()
    expect(bad.append(new Uint8Array(32).fill(1))).toBe(false)
    expect(bad.frameCount).toBe(0)

    const a = new VisualizerEnvelope()
    a.append(encodeEnvelopeHeader(20, 1))
    a.append(makeFrame({ bass: 0.2, width: 0.2 }))
    a.markComplete()

    const b = new VisualizerEnvelope()
    b.append(encodeEnvelopeHeader(20, 1))
    b.append(makeFrame({ bass: 1.0, width: 0.8 }))
    b.markComplete()

    const out = createTimelineSample()
    const scratch = createTimelineSample()
    expect(a.sampleAt(0, out)).toBe(true)
    b.blendInto(0, 0.5, out, scratch)
    expect(out.bass).toBeCloseTo(0.5, 2)
    expect(out.width).toBeCloseTo(0.5, 2)
  })
})

describe('VisualizerClock', () => {
  it('slews small drift smoothly and snaps immediately on seeks', () => {
    const clock = new VisualizerClock()
    clock.setSync({ entryId: 'e1', positionMs: 10_000, at: 5000, rate: 1 }, 5000, 1000)
    expect(clock.positionAt(1500).positionMs).toBeCloseTo(10_500, 1)

    // Small 30 ms drift: slews instead of snapping instantly.
    clock.setSync({ entryId: 'e1', positionMs: 10_530, at: 5500, rate: 1 }, 5500, 1500)
    expect(clock.positionAt(1500).positionMs).toBeCloseTo(10_500, 1)
    // After 1 second of slewing (4x tau), drift is under 1 ms.
    expect(Math.abs(clock.positionAt(2500).positionMs - 11_530)).toBeLessThan(1)

    // Large seek (>60 ms): snaps immediately.
    clock.setSync({ entryId: 'e1', positionMs: 42_000, at: 6500, rate: 1 }, 6500, 2500)
    expect(clock.positionAt(2500).positionMs).toBeCloseTo(42_000, 1)

    // User sync trim shifts reported playhead without disturbing underlying beacon.
    clock.setOffsetMs(-50)
    expect(clock.positionAt(2500).positionMs).toBeCloseTo(41_950, 1)
  })
})

describe('VisualizerMotion', () => {
  it('attacks quickly on kicks, decays smoothly, and integrates beat-locked flow', () => {
    const motion = new VisualizerMotion()
    motion.step({ sub: 1, bass: 1, mid: 0.4, vocal: 0.2, high: 0.3, onset: 1, centroid: 0.6, width: 0.5 }, 0.016, 0, 120, 0)
    // Fast attack (~6 ms onset, ~12 ms sub): most of the way up in a single 16 ms frame.
    expect(motion.onset).toBeGreaterThan(0.9)
    expect(motion.sub).toBeGreaterThan(0.7)
    expect(motion.beatPulse).toBeGreaterThan(0.5)
    const peakOnset = motion.onset

    // Drop input to 0: release (~190 ms) decays smoothly rather than snapping to zero.
    motion.step({ sub: 0, bass: 0, mid: 0, vocal: 0, high: 0, onset: 0, centroid: 0.6, width: 0.5 }, 0.016, 16, 120, 0)
    expect(motion.onset).toBeGreaterThan(peakOnset * 0.8)
    expect(motion.onset).toBeLessThan(peakOnset)
    expect(motion.flowPhase).toBeGreaterThan(0)
  })
})
