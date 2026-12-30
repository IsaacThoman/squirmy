import { describe, expect, it } from 'vitest'
import { PlaybackDescriptor } from './playback.js'
import { CommandEnvelope, JamCommand, QueueEntry, QueueEntryRef, ServerEvent, SessionCommand, SessionHelloAck, SessionState, SignalReport, VisualizerSync } from './session.js'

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
    expect(SessionHelloAck.parse({ ...hello, supportsIfPlayback: true }).supportsPlaybackRevision).toBeUndefined()
    expect(legacy.supportsLastPlaybackCommandId).toBeUndefined()
    expect(legacy.supportsSleepTimerRevision).toBeUndefined()
    expect(legacy.restartedFromAnchorAt).toBeUndefined()
    const guards = {
      supportsIfPlayback: true, supportsPlaybackRevision: true, supportsLastPlaybackCommandId: true, supportsSleepTimerRevision: true,
    }
    const updated = { ...hello, signal: { ...report, deviceId: 'tv' }, ...guards, restartedFromAnchorAt: 0 }
    expect(SessionHelloAck.parse(updated)).toMatchObject({ signal: { deviceId: 'tv' }, ...guards, restartedFromAnchorAt: 0 })
  })
})

describe('sleep timer revision contract', () => {
  const baseState = {
    current: null, playing: false, positionMs: 0, anchorAt: 0, stalled: false, activeDeviceId: null,
    shuffle: false, repeat: 'off' as const, autoplay: true, context: null, fromManual: false, volumes: {},
  }

  it('allows optional sleepTimerRevision on SessionState while keeping SleepTimer unchanged', () => {
    expect(SessionState.parse(baseState).sleepTimerRevision).toBeUndefined()
    const withTimer = SessionState.parse({ ...baseState, sleepTimer: { kind: 'track' }, sleepTimerRevision: 'rev-1' })
    expect(withTimer.sleepTimer).toEqual({ kind: 'track' })
    expect(withTimer.sleepTimerRevision).toBe('rev-1')
    expect(SessionState.safeParse({ ...baseState, sleepTimerRevision: '' }).success).toBe(false)
    expect(SessionState.safeParse({ ...baseState, sleepTimerRevision: 'x'.repeat(65) }).success).toBe(false)
  })

  it('accepts old snapshots and validates the command that armed the active timer', () => {
    const state = { ...baseState, sleepTimer: { kind: 'track' }, sleepTimerRevision: 'rev-1' }
    expect(SessionState.parse(state).sleepTimerCommandId).toBeUndefined()
    expect(SessionState.parse({ ...state, sleepTimerCommandId: 'arm' }).sleepTimerCommandId).toBe('arm')
    for (const sleepTimerCommandId of ['', 'x'.repeat(65), null]) {
      expect(SessionState.safeParse({ ...state, sleepTimerCommandId }).success).toBe(false)
    }
  })

  it('validates optional string or explicit null ifSleepTimerRevision on CommandEnvelope', () => {
    const base = { commandId: 'cmd-1', command: { type: 'pause' as const } }
    expect(CommandEnvelope.parse(base).ifSleepTimerRevision).toBeUndefined()
    expect(CommandEnvelope.parse({ ...base, ifSleepTimerRevision: null }).ifSleepTimerRevision).toBeNull()
    expect(CommandEnvelope.parse({ ...base, ifSleepTimerRevision: 'rev-1' }).ifSleepTimerRevision).toBe('rev-1')
    expect(CommandEnvelope.parse({ ...base, ifSleepTimerRevision: 'r'.repeat(64) }).ifSleepTimerRevision).toBe('r'.repeat(64))
    expect(CommandEnvelope.safeParse({ ...base, ifSleepTimerRevision: '' }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...base, ifSleepTimerRevision: 'r'.repeat(65) }).success).toBe(false)
  })

  it('validates optional playbackRevision on SessionState and ifPlayback.revision on CommandEnvelope', () => {
    expect(SessionState.parse(baseState).playbackRevision).toBeUndefined()
    expect(SessionState.parse(baseState).lastPlaybackCommandId).toBeUndefined()
    expect(SessionState.parse({ ...baseState, playbackRevision: 'play-1', lastPlaybackCommandId: 'cmd-1' })).toMatchObject({
      playbackRevision: 'play-1', lastPlaybackCommandId: 'cmd-1',
    })
    expect(SessionState.parse({ ...baseState, playbackRevision: 'p'.repeat(64), lastPlaybackCommandId: 'c'.repeat(64) })).toMatchObject({
      playbackRevision: 'p'.repeat(64), lastPlaybackCommandId: 'c'.repeat(64),
    })
    expect(SessionState.safeParse({ ...baseState, playbackRevision: '' }).success).toBe(false)
    expect(SessionState.safeParse({ ...baseState, playbackRevision: 'p'.repeat(65) }).success).toBe(false)
    for (const lastPlaybackCommandId of ['', 'c'.repeat(65), null]) {
      expect(SessionState.safeParse({ ...baseState, lastPlaybackCommandId }).success).toBe(false)
    }

    const base = { commandId: 'cmd-1', command: { type: 'pause' as const }, ifPlayback: { activeDeviceId: null, entryId: null } }
    expect(CommandEnvelope.parse(base).ifPlayback?.revision).toBeUndefined()
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: null } }).ifPlayback?.revision).toBeNull()
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'play-1' } }).ifPlayback?.revision).toBe('play-1')
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'p'.repeat(64) } }).ifPlayback?.revision).toBe('p'.repeat(64))
    expect(CommandEnvelope.safeParse({ ...base, ifPlayback: { ...base.ifPlayback, revision: '' } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'p'.repeat(65) } }).success).toBe(false)
  })
})

describe('sleep timer deadlines', () => {
  it('keeps the optional deadline on timed requests and accepts older clients', () => {
    const timer = { kind: 'time', durationMs: 900_000 }
    const request = { type: 'setSleepTimer', timer }
    expect(SessionCommand.parse(request)).toEqual(request)
    const replay = { ...request, timer: { ...timer, endsAt: 1_800_000_900_000 } }
    expect(SessionCommand.parse(replay)).toEqual(replay)
    expect(JamCommand.safeParse(request).success).toBe(true)
    expect(JamCommand.safeParse(replay).success).toBe(false)
    const packet = { commandId: 'late', command: replay }
    const ifPlayback = { activeDeviceId: 'phone', entryId: 'song', anchorAt: 10, positionMs: 0, playing: true }
    expect(CommandEnvelope.safeParse({ ...packet, ifPlayback }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...packet, ifSleepTimerRevision: null }).success).toBe(false)
    const guarded = { ...packet, ifSleepTimerRevision: null }
    expect(CommandEnvelope.safeParse({ ...guarded, ifPlayback: { ...ifPlayback, trackId: id } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...guarded, ifPlayback: { ...ifPlayback, revision: null } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...guarded, ifPlayback: { ...ifPlayback, trackId: id, revision: 'p1' } }).success).toBe(true)
    expect(CommandEnvelope.safeParse({ ...guarded, ifPlayback: { ...ifPlayback, entryId: null, revision: null } }).success).toBe(true)
    for (const endsAt of [NaN, Infinity, -1, null, 'soon']) {
      expect(SessionCommand.safeParse({ ...request, timer: { ...timer, endsAt } }).success).toBe(false)
    }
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
