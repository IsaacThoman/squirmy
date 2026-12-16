import type { JamInfo } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { addedByName, withoutJam } from './jam.js'
import { createInitialSession, reduceSession, type Session } from './reducer.js'

const HOST = '01900000-0000-7000-8000-000000000001'
const GUEST = '01900000-0000-7000-8000-000000000002'
const TRACK = '01900000-0000-7000-8000-0000000000aa'

const jam: JamInfo = {
  id: '01900000-0000-7000-8000-000000000003',
  hostUserId: HOST,
  members: [{ userId: HOST, name: 'Host', joinedAt: 1 }, { userId: GUEST, name: 'Guest', joinedAt: 2 }],
  startedAt: 1,
}

function hostSession(): Session {
  const played = reduceSession(createInitialSession(), {
    command: { type: 'playTracks', tracks: [{ trackId: TRACK, durationMs: 200_000, addedBy: HOST }], seed: 1 },
    now: 1000,
    commandId: 'c1',
    deviceId: 'host-device',
  })
  return { ...played, jam, volumes: { 'host-device': 0.5 }, sleepTimer: { kind: 'track' } }
}

describe('listening together', () => {
  it('detaches without carrying the guest list or changing playback', () => {
    const host = hostSession()
    expect(withoutJam(host)).toMatchObject({ playing: true, anchorAt: 1000, current: host.current })
    expect(withoutJam(host).jam).toBeUndefined()
    expect(host.jam).toBe(jam)
  })

  it('keeps who added an entry, and names them while in the jam except for the viewer’s own', () => {
    const host = hostSession()
    const guestEntry = { addedBy: GUEST }
    expect(host.current!.addedBy).toBe(HOST)
    expect(addedByName(host, host.current!)).toBe('Host')
    expect(addedByName(host, guestEntry)).toBe('Guest')
    // As host: hides own entries, names guest entries.
    expect(addedByName(host, host.current!, HOST)).toBeNull()
    expect(addedByName(host, guestEntry, HOST)).toBe('Guest')
    // Outside a jam: always null.
    expect(addedByName(withoutJam(host), host.current!)).toBeNull()
    expect(addedByName(withoutJam(host), guestEntry, HOST)).toBeNull()
  })
})
