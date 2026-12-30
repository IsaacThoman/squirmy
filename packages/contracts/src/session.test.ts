import { describe, expect, it } from 'vitest'
import { JamCommandRequest } from './jam.js'
import { PlaybackDescriptor } from './playback.js'
import { CommandEnvelope, JamCommand, QueueEntry, QueueEntryRef, ServerEvent, SessionCommand, SessionHello, SessionHelloAck, SessionState, SignalReport, VisualizerSync } from './session.js'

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
    expect(legacy.supportsPausedCommand).toBeUndefined()
    expect(legacy.restartedFromAnchorAt).toBeUndefined()
    const guards = {
      supportsIfPlayback: true, supportsPlaybackRevision: true, supportsLastPlaybackCommandId: true, supportsSleepTimerRevision: true,
      supportsPausedCommand: true,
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

    expect(SessionState.parse(baseState).rateBasePlayback).toBeUndefined()
    expect(SessionState.parse({ ...baseState, playbackRevision: 'play-2', lastPlaybackCommandId: 'rate-1', rateBasePlayback: { revision: 'play-1' } })).toMatchObject({
      playbackRevision: 'play-2', lastPlaybackCommandId: 'rate-1', rateBasePlayback: { revision: 'play-1' },
    })
    expect(SessionState.parse({
      ...baseState, playbackRevision: 'play-2', lastPlaybackCommandId: 'rate-1',
      rateBasePlayback: { revision: 'p'.repeat(64), commandId: 'c'.repeat(64) },
    })).toMatchObject({
      rateBasePlayback: { revision: 'p'.repeat(64), commandId: 'c'.repeat(64) },
    })
    for (const rateBasePlayback of [
      null,
      {},
      { revision: '' },
      { revision: 'p'.repeat(65) },
      { revision: 'play-1', commandId: '' },
      { revision: 'play-1', commandId: 'c'.repeat(65) },
      { revision: 'play-1', commandId: null },
    ]) {
      expect(SessionState.safeParse({ ...baseState, rateBasePlayback }).success).toBe(false)
    }

    const base = { commandId: 'cmd-1', command: { type: 'pause' as const }, ifPlayback: { activeDeviceId: null, entryId: null } }
    expect(CommandEnvelope.parse(base).ifPlayback?.revision).toBeUndefined()
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: null } }).ifPlayback?.revision).toBeNull()
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'play-1' } }).ifPlayback?.revision).toBe('play-1')
    expect(CommandEnvelope.parse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'p'.repeat(64) } }).ifPlayback?.revision).toBe('p'.repeat(64))
    expect(CommandEnvelope.safeParse({ ...base, ifPlayback: { ...base.ifPlayback, revision: '' } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ ...base, ifPlayback: { ...base.ifPlayback, revision: 'p'.repeat(65) } }).success).toBe(false)
  })

  it('validates the optional playhead revision in a session and a reconnect', () => {
    expect(SessionState.parse(baseState).playheadRevision).toBeUndefined()
    expect(SessionState.parse({ ...baseState, playheadRevision: null }).playheadRevision).toBeNull()
    expect(SessionState.parse({ ...baseState, playheadRevision: 'play-1' }).playheadRevision).toBe('play-1')
    expect(SessionState.safeParse({ ...baseState, playheadRevision: '' }).success).toBe(false)
    const helloBase = { device: { id: 'phone-001', name: 'Phone', kind: 'ios' as const }, canPlay: true, detached: false }
    const playingBase = { entryId: 'e1', positionMs: 5_000, at: 10_000 }
    expect(SessionHello.parse({ ...helloBase, playing: playingBase }).playing?.revision).toBeUndefined()
    expect(SessionHello.parse({ ...helloBase, playing: { ...playingBase, revision: null } }).playing?.revision).toBeNull()
    expect(SessionHello.parse({ ...helloBase, playing: { ...playingBase, revision: 'play-1' } }).playing?.revision).toBe('play-1')
    expect(SessionHello.parse({ ...helloBase, playing: { ...playingBase, revision: 'p'.repeat(64) } }).playing?.revision).toBe('p'.repeat(64))
    expect(SessionHello.safeParse({ ...helloBase, playing: { ...playingBase, revision: '' } }).success).toBe(false)
    expect(SessionHello.safeParse({ ...helloBase, playing: { ...playingBase, revision: 'p'.repeat(65) } }).success).toBe(false)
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

describe('paused command replay contract', () => {
  const track = { trackId: id, durationMs: 180_000 }
  const guard = { activeDeviceId: 'watch', entryId: 'e1', trackId: id, playing: false, revision: 'rev-1' }

  it('accepts paused: true only on allowed playback commands with full ifPlayback guards', () => {
    const allowed = [
      { command: { type: 'next' as const }, ifPlayback: guard },
      { command: { type: 'previous' as const, restart: false }, ifPlayback: guard },
      { command: { type: 'playTracks' as const, tracks: [track], seed: 1, playHere: true as const }, ifPlayback: { activeDeviceId: null, entryId: null, playing: false, revision: null } },
      { command: { type: 'playQueueEntry' as const, entryId: 'e2', playHere: true as const }, ifPlayback: { ...guard, activeDeviceId: null } },
      { command: { type: 'seek' as const, positionMs: 15_000 }, ifPlayback: { ...guard, playing: true } },
      { command: { type: 'trackEnded' as const, entryId: 'e1' }, ifPlayback: guard },
    ]
    for (const item of allowed) {
      const parsed = CommandEnvelope.parse({ commandId: 'cmd-1', paused: true, ...item })
      expect(parsed.paused).toBe(true)
    }

    // Non-literal values are rejected.
    for (const paused of [false, null, 'true', 1]) {
      expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command: { type: 'next' }, ifPlayback: guard, paused }).success).toBe(false)
    }

    // Missing or incomplete ifPlayback is rejected.
    expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command: { type: 'next' }, paused: true }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command: { type: 'next' }, paused: true, ifPlayback: { activeDeviceId: null, entryId: 'e1', trackId: id, revision: 'rev-1' } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command: { type: 'next' }, paused: true, ifPlayback: { activeDeviceId: null, entryId: 'e1', trackId: id, playing: false } }).success).toBe(false)
    expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command: { type: 'next' }, paused: true, ifPlayback: { activeDeviceId: null, entryId: 'e1', playing: false, revision: 'rev-1' } }).success).toBe(false)
    // trackEnded must match the guarded entryId.
    expect(CommandEnvelope.safeParse({
      commandId: 'cmd-1', command: { type: 'trackEnded', entryId: 'e2' }, paused: true, ifPlayback: guard,
    }).success).toBe(false)
  })

  it('rejects paused: true on unsupported commands and never exposes it on guest jam requests', () => {
    const unsupported = [
      { type: 'play' as const },
      { type: 'pause' as const },
      { type: 'transfer' as const, deviceId: 'watch', play: false },
      { type: 'continueFrom' as const, tracks: [track], index: 0, seed: 1, context: { type: 'album' as const, id, title: 'A' } },
      { type: 'setRate' as const, rate: 1.5 },
      { type: 'setShuffle' as const, value: true, seed: 1 },
      { type: 'setRepeat' as const, value: 'all' as const },
      { type: 'setAutoplay' as const, value: false },
      { type: 'enqueue' as const, tracks: [track], placement: 'next' as const },
      { type: 'removeFromQueue' as const, entryId: 'e1' },
      { type: 'moveInQueue' as const, entryId: 'e1', toIndex: 0 },
      { type: 'clearQueue' as const },
      { type: 'clearHistory' as const },
      { type: 'undo' as const, commandId: 'prev' },
      { type: 'setVolume' as const, deviceId: 'watch', value: 0.5 },
      { type: 'setSleepTimer' as const, timer: null },
    ]
    for (const command of unsupported) {
      expect(CommandEnvelope.safeParse({ commandId: 'cmd-1', command, ifPlayback: guard, paused: true }).success).toBe(false)
    }

    // Guests cannot ask for paused replay.
    const guest = JamCommandRequest.parse({ commandId: 'g-1', command: { type: 'next' }, paused: true } as unknown)
    expect('paused' in guest).toBe(false)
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
