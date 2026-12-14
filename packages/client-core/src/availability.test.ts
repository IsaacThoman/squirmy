import type { AlbumSummary, TrackAvailability } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import {
  albumNote, albumPresentation, ARTIST_BLOCKED_LABEL, artistAvailabilityNote, artistBlocked, artistReleaseCounts, blockedLabel, canFetch, EXPLICIT_OFF_LABEL,
  explicitBlocked, isArtistBlocked, isPlayable, isTrackBlocked, librarySave, playableIfUnblocked, startsPreparing, TRACK_BLOCKED_LABEL, trackBlockLabel, UNAVAILABLE_LABEL,
  unavailableLabel, type Viewer,
} from './availability.js'

const admin: Viewer = { role: 'admin', canAcquire: false }
const fetcher: Viewer = { role: 'member', canAcquire: true }
const member: Viewer = { role: 'member', canAcquire: false }

const album = (availability: AlbumSummary['availability'], ownedTrackCount = 0, trackCount = 13) => ({ availability, trackCount, ownedTrackCount })

describe('canFetch', () => {
  it('is true for admins and members with canAcquire only', () => {
    expect(canFetch(admin)).toBe(true)
    expect(canFetch(fetcher)).toBe(true)
    expect(canFetch(member)).toBe(false)
    expect(canFetch(null)).toBe(false)
    expect(canFetch(undefined)).toBe(false)
  })
})

describe('isPlayable', () => {
  const cells: [TrackAvailability, boolean, boolean][] = [
    // availability, requester, non-requester
    ['server', true, true],
    ['on_demand', true, false],
    // A provider's holding: the operator has the file, so who may fetch does not matter.
    ['remote', true, true],
    ['none', false, false],
  ]
  it.each(cells)('%s: requester %s, non-requester %s', (availability, requester, other) => {
    expect(isPlayable({ availability }, fetcher)).toBe(requester)
    expect(isPlayable({ availability }, admin)).toBe(requester)
    expect(isPlayable({ availability }, member)).toBe(other)
    expect(isPlayable({ availability }, null)).toBe(other)
  })
})

describe('startsPreparing', () => {
  it('is true of tracks the server fetches when they are played', () => {
    expect((['server', 'on_demand', 'remote', 'none'] as const).map((availability) => startsPreparing({ availability }))).toEqual([false, true, true, false])
  })
})

describe('explicit content', () => {
  const off: Viewer = { ...admin, allowsExplicit: false }
  it('keeps an explicit song from a viewer who has explicit content off, whatever its availability', () => {
    expect(isPlayable({ availability: 'server', explicit: true }, off)).toBe(false)
    expect(explicitBlocked({ explicit: true }, off)).toBe(true)
    expect(unavailableLabel({ explicit: true }, off)).toBe(EXPLICIT_OFF_LABEL)
  })
  it('plays clean and unknown songs for them, and everything for anyone else', () => {
    expect(isPlayable({ availability: 'server', explicit: false }, off)).toBe(true)
    expect(isPlayable({ availability: 'server', explicit: null }, off)).toBe(true)
    expect(isPlayable({ availability: 'server', explicit: true }, { ...admin, allowsExplicit: true })).toBe(true)
    // A viewer that does not say keeps nothing back.
    expect(isPlayable({ availability: 'server', explicit: true }, admin)).toBe(true)
    expect(unavailableLabel({ explicit: true }, admin)).toBe(UNAVAILABLE_LABEL)
  })
})

describe('blocked artists', () => {
  const blockedId = '01900000-0000-7000-8000-000000000001'
  const otherId = '01900000-0000-7000-8000-000000000002'
  const blocking: Viewer = { ...admin, blockedArtistIds: [blockedId] }

  it('refuses tracks and dims albums crediting a blocked artist, whatever their availability', () => {
    const track = { availability: 'server' as const, artists: [{ id: otherId }, { id: blockedId }] }
    expect(isArtistBlocked(blockedId, blocking)).toBe(true)
    expect(isArtistBlocked(otherId, blocking)).toBe(false)
    expect(artistBlocked(track, blocking)).toBe(true)
    expect(isPlayable(track, blocking)).toBe(false)
    expect(unavailableLabel(track, blocking)).toBe(ARTIST_BLOCKED_LABEL)
    expect(albumPresentation({ availability: 'full', artists: [{ id: blockedId }] }, blocking)).toBe('dimmed')
  })

  it('leaves tracks and albums by other artists playable', () => {
    const track = { availability: 'server' as const, artists: [{ id: otherId }] }
    expect(artistBlocked(track, blocking)).toBe(false)
    expect(isPlayable(track, blocking)).toBe(true)
    expect(albumPresentation({ availability: 'full', artists: [{ id: otherId }] }, blocking)).toBe('normal')
  })
})

describe('blocked songs', () => {
  const artistId = '01900000-0000-7000-8000-000000000001'
  const blocking: Viewer = { ...admin, blockedArtistIds: [artistId] }

  it('grays a song the viewer blocked, whatever its availability, and words its menu entry', () => {
    const track = { availability: 'server' as const, blocked: true, artists: [{ id: '01900000-0000-7000-8000-000000000002' }] }
    expect(isTrackBlocked(track, admin)).toBe(true)
    expect(isPlayable(track, admin)).toBe(false)
    expect(playableIfUnblocked(track, admin)).toBe(true)
    expect(blockedLabel(track, admin)).toBe(TRACK_BLOCKED_LABEL)
    expect(unavailableLabel(track, admin)).toBe(TRACK_BLOCKED_LABEL)
    expect(trackBlockLabel(track)).toBe('Unblock song')
    expect(trackBlockLabel({ ...track, blocked: false })).toBe('Block song')
  })

  it('counts a song by a blocked artist as blocked, and names the artist first', () => {
    const byBlocked = { availability: 'server' as const, blocked: false, artists: [{ id: artistId }] }
    expect(isTrackBlocked(byBlocked, blocking)).toBe(true)
    expect(blockedLabel(byBlocked, blocking)).toBe(ARTIST_BLOCKED_LABEL)
    expect(blockedLabel({ ...byBlocked, blocked: true }, blocking)).toBe(ARTIST_BLOCKED_LABEL)
    expect(trackBlockLabel(byBlocked)).toBe('Block song')
  })

  it('leaves an unblocked song playable, and keeps blocking apart from availability', () => {
    const track = { availability: 'none' as const, blocked: false, artists: [] }
    expect(isTrackBlocked(track, blocking)).toBe(false)
    expect(blockedLabel(track, blocking)).toBeNull()
    expect(playableIfUnblocked(track, blocking)).toBe(false)
    expect(isPlayable({ ...track, availability: 'server' }, blocking)).toBe(true)
  })
})

describe('albumPresentation and albumNote', () => {
  const table: [AlbumSummary['availability'], 'normal' | 'dimmed', 'normal' | 'dimmed', string | null][] = [
    // availability, requester, non-requester, non-requester's page line
    ['full', 'normal', 'normal', null],
    ['partial', 'normal', 'normal', '8 of 13 songs available'],
    ['on_demand', 'normal', 'dimmed', null],
    ['none', 'dimmed', 'dimmed', null],
  ]
  it.each(table)('%s: requester %s, non-requester %s', (availability, requester, other, note) => {
    const owned = availability === 'full' ? 13 : availability === 'partial' ? 8 : 0
    expect(albumPresentation({ availability }, fetcher)).toBe(requester)
    expect(albumPresentation({ availability }, member)).toBe(other)
    expect(albumPresentation({ availability }, null)).toBe(other)
    expect(albumNote(album(availability, owned), member)).toBe(note)
    expect(albumNote(album(availability, owned), fetcher)).toBeNull()
    expect(albumNote(album(availability, owned), admin)).toBeNull()
  })

  it('labels unavailable music with one phrase', () => {
    expect(UNAVAILABLE_LABEL).toBe('Not available')
  })
})

describe('librarySave', () => {
  it('is the heart: saved items offer Remove, others Save', () => {
    expect(librarySave({ liked: true })).toEqual({ saved: true, label: 'Remove from library' })
    expect(librarySave({ liked: false })).toEqual({ saved: false, label: 'Save to library' })
  })

  it('follows what the user just did ahead of the server', () => {
    expect(librarySave({ liked: false }, true)).toEqual({ saved: true, label: 'Remove from library' })
    expect(librarySave({ liked: true }, false)).toEqual({ saved: false, label: 'Save to library' })
  })
})

describe('artistAvailabilityNote', () => {
  const counted = { releaseCount: 1200, ownedReleaseCount: 3 }

  it('tells someone who may not fetch how much of the discography plays', () => {
    expect(artistAvailabilityNote(counted, member)).toBe('3 of 1,200 releases available')
    expect(artistAvailabilityNote(counted, null)).toBe('3 of 1,200 releases available')
  })

  it('says nothing to a requester, or when everything plays', () => {
    expect(artistAvailabilityNote(counted, admin)).toBeNull()
    expect(artistAvailabilityNote(counted, fetcher)).toBeNull()
    expect(artistAvailabilityNote({ releaseCount: 4, ownedReleaseCount: 4 }, member)).toBeNull()
  })

  it('counts what the server counted', () => {
    expect(artistReleaseCounts(counted)).toEqual({ total: 1200, playing: 3 })
  })
})
