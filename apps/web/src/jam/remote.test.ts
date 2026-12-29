import { ApiError, createInitialSession } from '@squirmy/client-core'
import { COMMAND_TRACK_LIMIT } from '@squirmy/contracts/runtime'
import { JamCommandRequest, type JamJoined, type JamSnapshot, type QueueEntry, type TrackSummary } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { exitReason, join } from './api'
import { JamRemote, type GuestContext } from './remote'

const token = 'b'.repeat(32)
const guestToken = 'guest-secret'
const hostId = '00000000-0000-4000-8000-000000000001'
const participantId = '00000000-0000-4000-8000-000000000002'
const baseTrack = track('night-swimming')

function makeTrack(index: number, availability: TrackSummary['availability'] = 'server'): TrackSummary {
  return {
    ...baseTrack,
    id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`,
    title: `Song ${index}`,
    availability,
  }
}

function makeEntry(slug = 'night-swimming'): QueueEntry {
  const song = track(slug)
  return { id: slug, trackId: song.id, albumId: song.album?.id ?? null, durationMs: song.durationMs, state: 'ready', addedBy: participantId }
}

function makeSnapshot(overrides: Partial<JamSnapshot> = {}): JamSnapshot {
  const now = Date.now()
  return {
    version: 10,
    queueVersion: 1,
    serverTime: now,
    hostName: 'Kai',
    members: [
      { userId: hostId, name: 'Kai', joinedAt: now },
      { userId: participantId, name: 'Guest 1', joinedAt: now },
    ],
    deviceName: 'Speaker',
    outputId: 'out-1',
    volume: 0.5,
    appliedCommandId: null,
    state: {
      ...createInitialSession(),
      current: makeEntry(),
      playing: true,
      anchorAt: now,
      positionMs: 1_000,
    },
    queue: { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] },
    ...overrides,
  }
}

function setupRemote(initial = makeSnapshot()) {
  const commands: JamCommandRequest[] = []
  const commandResolvers: Array<(response: Response) => void> = []
  const polls: Array<{ signal: AbortSignal; resolve: (response: Response) => void }> = []
  const exits: string[] = []
  sessionStorage.setItem('squirmy.jam.' + token, guestToken)

  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    const url = new URL(path, 'https://example.test')
    const route = url.pathname.slice('/api/v1/jam/'.length)
    if (route === 'session') {
      return new Promise<Response>(resolve => polls.push({ signal: init.signal!, resolve }))
    }
    if (route === 'command') {
      commands.push(JamCommandRequest.parse(JSON.parse(String(init.body))))
      return new Promise<Response>(resolve => commandResolvers.push(resolve))
    }
    if (route === 'tracks/summaries') {
      return Response.json({ tracks: [], requestedIds: [] })
    }
    throw new Error('Unexpected fetch ' + path)
  }))

  const joined: JamJoined = { guestToken, participantId, snapshot: initial }
  const remote = new JamRemote(token, joined, reason => exits.push(reason))
  const stop = remote.start()
  return {
    remote,
    commands,
    commandResolvers,
    exits,
    stop,
    deliver: (response: Response) => {
      polls.at(-1)!.resolve(response)
    },
    ack: async (index: number, response: Response) => {
      await vi.waitFor(() => expect(commandResolvers[index]).toBeDefined())
      commandResolvers[index]!(response)
    },
  }
}

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('jam exitReason and token cleanup', () => {
  it('maps jam_full, jam_expired, jam_removed, jam_ended and jam_not_found', () => {
    expect(exitReason(new ApiError(409, 'jam_full', 'Full'))).toBe('full')
    expect(exitReason(new ApiError(401, 'jam_expired', 'Expired'))).toBe('expired')
    expect(exitReason(new ApiError(403, 'jam_removed', 'Removed'))).toBe('removed')
    expect(exitReason(new ApiError(410, 'jam_ended', 'Ended'))).toBe('ended')
    expect(exitReason(new ApiError(404, 'jam_not_found', 'Missing'))).toBe('ended')
    expect(exitReason(new ApiError(503, 'unavailable', 'Retry'))).toBeNull()
  })

  it('clears saved token on join failure for jam_expired, jam_ended and jam_full, but retains it on jam_removed', async () => {
    for (const [status, code, shouldKeep] of [
      [401, 'jam_expired', false],
      [410, 'jam_ended', false],
      [404, 'jam_not_found', false],
      [409, 'jam_full', false],
      [403, 'jam_removed', true],
    ] as const) {
      sessionStorage.setItem('squirmy.jam.' + token, guestToken)
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code, message: code } }, { status })))
      await expect(join(token, new AbortController().signal)).rejects.toMatchObject({ code })
      expect(sessionStorage.getItem('squirmy.jam.' + token)).toBe(shouldKeep ? guestToken : null)
    }
  })

  it('clears saved token when an active remote exits with jam_expired or jam_ended', async () => {
    const expired = setupRemote()
    try {
      expired.deliver(Response.json({ error: { code: 'jam_expired', message: 'Expired' } }, { status: 401 }))
      await vi.waitFor(() => expect(expired.exits).toEqual(['expired']))
      expect(sessionStorage.getItem('squirmy.jam.' + token)).toBeNull()
    } finally {
      expired.stop()
    }

    const ended = setupRemote()
    try {
      ended.deliver(Response.json({ error: { code: 'jam_ended', message: 'Ended' } }, { status: 410 }))
      await vi.waitFor(() => expect(ended.exits).toEqual(['ended']))
      expect(sessionStorage.getItem('squirmy.jam.' + token)).toBeNull()
    } finally {
      ended.stop()
    }
  })
})

describe('JamRemote optimistic preview and appliedCommandId reconciliation', () => {
  it('steps from the latest guest volume while earlier commands await confirmation', () => {
    const ctx = setupRemote()
    try {
      ctx.remote.controls.stepVolume(-1)
      ctx.remote.controls.stepVolume(-1)
      expect(ctx.remote.getSnapshot().volume).toBe(0.4)
      ctx.remote.controls.stepVolume(1)
      expect(ctx.remote.getSnapshot().volume).toBe(0.45)
    } finally {
      ctx.stop()
    }
  })

  it('optimistically sets and clears timed, track, and queue sleep timers and rolls back rejected commands', async () => {
    const ctx = setupRemote()
    try {
      ctx.remote.controls.setSleepTimer({ kind: 'time', durationMs: 15 * 60_000 })
      expect(ctx.remote.getSnapshot().session.sleepTimer).toMatchObject({ kind: 'time', durationMs: 15 * 60_000 })

      await ctx.ack(0, Response.json({ error: { code: 'conflict', message: 'Rejected' } }, { status: 409 }))
      await vi.waitFor(() => expect(ctx.remote.getSnapshot().session.sleepTimer).toBeUndefined())

      ctx.remote.controls.setSleepTimer({ kind: 'track' })
      expect(ctx.remote.getSnapshot().session.sleepTimer).toEqual({ kind: 'track' })

      ctx.remote.controls.setSleepTimer({ kind: 'queue' })
      expect(ctx.remote.getSnapshot().session.sleepTimer).toEqual({ kind: 'queue' })

      ctx.remote.controls.setSleepTimer(null)
      expect(ctx.remote.getSnapshot().session.sleepTimer).toBeUndefined()
    } finally {
      ctx.stop()
    }
  })

  it('drops commands already confirmed by appliedCommandId while keeping subsequent unapplied commands', async () => {
    const ctx = setupRemote()
    try {
      // Queue two sequential commands; command 1 is in flight and command 2 waits in the tail.
      ctx.remote.controls.setSleepTimer({ kind: 'track' })
      ctx.remote.controls.setRate(1.5)
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(1))
      const firstId = ctx.commands[0]!.commandId

      // Snapshot confirms firstId was applied, AND another user already cleared the sleep timer,
      // all before the HTTP response to command 1 arrives.
      ctx.deliver(Response.json(makeSnapshot({
        version: 12,
        queue: undefined,
        appliedCommandId: firstId,
      })))

      // Command 1 is reconciled away (sleepTimer reflects server's cleared state),
      // while command 2 (setRate 1.5) stays optimistically applied.
      await vi.waitFor(() => expect(ctx.remote.getSnapshot().session.sleepTimer).toBeUndefined())
      expect(ctx.remote.getSnapshot().session.rate).toBe(1.5)

      await ctx.ack(0, Response.json({ ok: true, version: 11 }))
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(2))
      expect(ctx.commands[1]!.command).toEqual({ type: 'setRate', rate: 1.5 })
    } finally {
      ctx.stop()
    }
  })
})

describe('JamRemote controls.play windowing past COMMAND_TRACK_LIMIT', () => {
  const likedContext: GuestContext = { type: 'liked', id: null, title: 'Liked Songs' }

  it('windows around a track near the end of a >5,000-track list, keeping both preceding and trailing songs', async () => {
    const ctx = setupRemote()
    try {
      const tracks = Array.from({ length: COMMAND_TRACK_LIMIT + 200 }, (_, i) => makeTrack(i))
      const chosen = tracks[COMMAND_TRACK_LIMIT + 5]!
      ctx.remote.controls.play(tracks, likedContext, chosen)
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(1))
      const command = ctx.commands[0]!.command
      expect(command.type).toBe('playTracks')
      if (command.type !== 'playTracks') return
      expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT)
      expect(command.startIndex).toBe(COMMAND_TRACK_LIMIT - 195)
      expect(command.tracks[command.startIndex!]?.trackId).toBe(chosen.id)
      expect(command.tracks[0]?.trackId).toBe(tracks[200]!.id)
      expect(command.tracks.at(-1)?.trackId).toBe(tracks.at(-1)!.id)
    } finally {
      ctx.stop()
    }
  })

  it('windows from the tapped track forward when more than COMMAND_TRACK_LIMIT tracks follow it', async () => {
    const ctx = setupRemote()
    try {
      const tracks = Array.from({ length: COMMAND_TRACK_LIMIT * 2 + 500 }, (_, i) => makeTrack(i))
      const chosen = tracks[COMMAND_TRACK_LIMIT + 5]!
      ctx.remote.controls.play(tracks, likedContext, chosen)
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(1))
      const command = ctx.commands[0]!.command
      expect(command.type).toBe('playTracks')
      if (command.type !== 'playTracks') return
      expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT)
      expect(command.startIndex).toBe(0)
      expect(command.tracks[0]?.trackId).toBe(chosen.id)
      expect(command.tracks.at(-1)?.trackId).toBe(tracks[COMMAND_TRACK_LIMIT * 2 + 4]!.id)
    } finally {
      ctx.stop()
    }
  })

  it('windows the final COMMAND_TRACK_LIMIT tracks when playing the very last track of a huge list', async () => {
    const ctx = setupRemote()
    try {
      const tracks = Array.from({ length: COMMAND_TRACK_LIMIT + 1000 }, (_, i) => makeTrack(i))
      const last = tracks.at(-1)!
      ctx.remote.controls.play(tracks, likedContext, last)
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(1))
      const command = ctx.commands[0]!.command
      expect(command.type).toBe('playTracks')
      if (command.type !== 'playTracks') return
      expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT)
      expect(command.startIndex).toBe(COMMAND_TRACK_LIMIT - 1)
      expect(command.tracks[command.startIndex!]?.trackId).toBe(last.id)
      expect(command.tracks[0]?.trackId).toBe(tracks[1000]!.id)
    } finally {
      ctx.stop()
    }
  })

  it('skips unavailable tracks while still landing startIndex on the chosen track past COMMAND_TRACK_LIMIT', async () => {
    const ctx = setupRemote()
    try {
      const tracks = Array.from({ length: COMMAND_TRACK_LIMIT + 300 }, (_, i) =>
        makeTrack(i, i % 100 === 0 && i !== COMMAND_TRACK_LIMIT + 50 ? 'none' : 'server'),
      )
      const chosen = tracks[COMMAND_TRACK_LIMIT + 50]!
      ctx.remote.controls.play(tracks, likedContext, chosen)
      await vi.waitFor(() => expect(ctx.commands).toHaveLength(1))
      const command = ctx.commands[0]!.command
      expect(command.type).toBe('playTracks')
      if (command.type !== 'playTracks') return
      expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT)
      expect(command.tracks[command.startIndex!]?.trackId).toBe(chosen.id)
      // Trailing playable tracks after chosen are preserved.
      expect(command.tracks.slice(command.startIndex! + 1).length).toBeGreaterThan(200)
    } finally {
      ctx.stop()
    }
  })
})
