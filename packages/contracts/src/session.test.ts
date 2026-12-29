import { describe, expect, it } from 'vitest'
import { PlaybackDescriptor } from './playback.js'
import { QueueEntry, QueueEntryRef, ServerEvent, SessionCommand, SessionHelloAck, SignalReport, VisualizerSync } from './session.js'

const id = '00000000-0000-4000-8000-000000000001'

describe('ServerEvent', () => {
  it('reads the playback.unavailable notice', () => {
    const event = { type: 'playback.unavailable', trackId: null, reason: null, kind: 'failures' }
    expect(ServerEvent.parse(event)).toEqual(event)
    expect(ServerEvent.safeParse({ type: 'playback.unavailable', trackId: null }).success).toBe(false)
  })
})

describe('signal path', () => {
  const report = {
    entryId: 'c1.0',
    trackId: id,
    source: { codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, channels: 2, bytes: 52_000_000, versionId: null },
    delivery: { profile: 'aac_256', transcoded: true, codec: 'aac', lossless: false, bitrate: 256_000, sampleRate: 48_000, bitDepth: null, reason: 'codec', local: false },
    normalization: { mode: 'auto', applied: 'track', gainDb: -4.2 },
  }

  it('reads a report, which describes the file', () => {
    expect(SignalReport.parse(report)).toEqual(report)
    expect(SignalReport.safeParse({ ...report, source: null }).success).toBe(false)
  })

  it('reads a hello answer with or without signal and playback guard support', () => {
    const snapshot = {
      version: 1, queueVersion: 1,
      state: { current: null, playing: false, positionMs: 0, anchorAt: 0, stalled: false, activeDeviceId: null, shuffle: false, repeat: 'off', autoplay: true, context: null, fromManual: false, volumes: {} },
      queue: { manual: [], queue: [], history: [], autoplayQueue: [], playOrder: [], playedInCycle: [] },
      scope: { type: 'shared' },
    }
    const hello = { serverTime: 0, snapshot, devices: [] }
    const legacy = SessionHelloAck.parse(hello)
    expect(legacy.signal).toBeUndefined()
    expect(legacy.supportsIfPlayback).toBeUndefined()
    expect(legacy.restartedFromAnchorAt).toBeUndefined()
    const updated = { ...hello, signal: { ...report, deviceId: 'tv' }, supportsIfPlayback: true, restartedFromAnchorAt: 0 }
    expect(SessionHelloAck.parse(updated)).toMatchObject({ signal: { deviceId: 'tv' }, supportsIfPlayback: true, restartedFromAnchorAt: 0 })
  })
})

describe('PlaybackDescriptor', () => {
  it('needs the file it describes', () => {
    const descriptor = {
      trackId: id, albumId: null, fileId: id, url: '/x', expiresAt: '2026-01-01T00:00:00.000Z', profile: 'original', transcoded: false,
      mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44_100, bitDepth: 16, durationMs: 1, bytes: null, normalization: null,
      transcodeReason: null, timing: null,
    }
    expect(PlaybackDescriptor.safeParse(descriptor).success).toBe(false)
    const source = { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: null, versionId: null }
    expect(PlaybackDescriptor.parse({ ...descriptor, source }).source).toEqual(source)
  })
})

describe('continueFrom', () => {
  const tracks = [{ trackId: '00000000-0000-4000-8000-000000000001', durationMs: 1 }]

  it('needs the context it makes current', () => {
    const command = { type: 'continueFrom', tracks, index: 0, seed: 1, context: { type: 'album', id: 'a', title: 'A' } }
    expect(SessionCommand.parse(command)).toEqual(command)
    expect(SessionCommand.safeParse({ ...command, context: null }).success).toBe(false)
    expect(SessionCommand.safeParse({ ...command, index: -1 }).success).toBe(false)
  })
})

describe('moveInQueue', () => {
  it('accepts an optional destination list', () => {
    expect(SessionCommand.parse({ type: 'moveInQueue', entryId: 'e1', toIndex: 0 })).toEqual({ type: 'moveInQueue', entryId: 'e1', toIndex: 0 })
    for (const toList of ['manual', 'queue', 'autoplayQueue'] as const) {
      const command = { type: 'moveInQueue', entryId: 'e1', toIndex: 2, toList }
      expect(SessionCommand.parse(command)).toEqual(command)
    }
    expect(SessionCommand.safeParse({ type: 'moveInQueue', entryId: 'e1', toIndex: 0, toList: 'history' }).success).toBe(false)
    expect(SessionCommand.safeParse({ type: 'moveInQueue', entryId: 'e1', toIndex: 0, toList: 'playedInCycle' }).success).toBe(false)
    expect(SessionCommand.safeParse({ type: 'moveInQueue', entryId: 'e1', toIndex: -1, toList: 'manual' }).success).toBe(false)
  })
})

describe('VisualizerSync', () => {
  it('validates precision playhead beacons with optional fileId and crossfade', () => {
    const sync = { entryId: 'e1', fileId: id, positionMs: 12_340, at: 1_700_000_000_000, rate: 1 }
    expect(VisualizerSync.parse(sync)).toEqual(sync)
    const withFade = { ...sync, crossfade: { fileId: id, positionMs: 180_000, mix: 0.4 } }
    expect(VisualizerSync.parse(withFade)).toEqual(withFade)
    expect(VisualizerSync.safeParse({ ...sync, rate: 3 }).success).toBe(false)
    expect(VisualizerSync.safeParse({ ...sync, positionMs: -1 }).success).toBe(false)
  })
})

describe('QueueEntry and QueueEntryRef skipped mark', () => {
  const base = { id: 'c1.0', trackId: id, albumId: null, durationMs: 200_000, state: 'ready' as const }

  it('accepts optional skipped: true on QueueEntry and rejects false or non-booleans', () => {
    expect(QueueEntry.parse(base)).toEqual(base)
    expect(QueueEntry.parse({ ...base, skipped: true })).toEqual({ ...base, skipped: true })
    expect(QueueEntry.safeParse({ ...base, skipped: false }).success).toBe(false)
    expect(QueueEntry.safeParse({ ...base, skipped: 'yes' }).success).toBe(false)
  })

  it('accepts optional boolean skipped delta on QueueEntryRef', () => {
    expect(QueueEntryRef.parse({ ref: 'c1.0' })).toEqual({ ref: 'c1.0' })
    expect(QueueEntryRef.parse({ ref: 'c1.0', skipped: true })).toEqual({ ref: 'c1.0', skipped: true })
    expect(QueueEntryRef.parse({ ref: 'c1.0', skipped: false })).toEqual({ ref: 'c1.0', skipped: false })
    expect(QueueEntryRef.safeParse({ ref: 'c1.0', skipped: 'yes' }).success).toBe(false)
  })
})
