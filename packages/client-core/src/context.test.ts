import { describe, expect, it } from 'vitest'
import { collectionPlayback, contextLabel, isOtherContext, nextFromTitle, playingFromLabel, previousFromTitle, searchContext } from './context.js'

describe('contextLabel', () => {
  it('names the kind of collection over its name', () => {
    expect(contextLabel({ type: 'album', id: 'a', title: 'Dummy' })).toEqual({ heading: 'Playing from album', title: 'Dummy' })
    expect(contextLabel({ type: 'mix', id: 'm', title: 'Mix 1 · Trip Hop' })).toEqual({ heading: 'Playing from mix', title: 'Mix 1 · Trip Hop' })
  })

  it('quotes the query of a search, and says nothing of a search without one', () => {
    expect(contextLabel(searchContext('  arca '))).toEqual({ heading: 'Playing from search', title: '“arca”' })
    expect(contextLabel(searchContext(''))).toBeNull()
  })

  it('names the user\'s own lists when they have no title, and leaves out unnamed contexts', () => {
    expect(contextLabel({ type: 'liked', id: null, title: null })).toEqual({ heading: 'Playing from', title: 'Liked Songs' })
    expect(contextLabel({ type: 'other', id: null, title: null })).toBeNull()
    expect(contextLabel({ type: 'album', id: 'a', title: ' ' })).toBeNull()
    expect(contextLabel(null)).toBeNull()
  })
})

describe('playingFromLabel', () => {
  it('says Autoplay while one of its suggestions plays, and the context otherwise', () => {
    const album = { type: 'album' as const, id: 'a', title: 'Dummy' }
    expect(playingFromLabel(album, { autoplay: true })).toEqual({ heading: 'Playing from', title: 'Autoplay' })
    expect(playingFromLabel(album, {})).toEqual({ heading: 'Playing from album', title: 'Dummy' })
    expect(playingFromLabel(null, null)).toBeNull()
  })

  it('says the queue while a song queued by hand plays, when the player passes it', () => {
    const album = { type: 'album' as const, id: 'a', title: 'Dummy' }
    expect(playingFromLabel(album, {}, { fromManual: true })).toEqual({ heading: 'Playing from', title: 'Next in queue' })
    expect(playingFromLabel(null, null, { fromManual: true })).toEqual({ heading: 'Playing from', title: 'Next in queue' })
    expect(playingFromLabel(album, { autoplay: true }, { fromManual: true })).toEqual({ heading: 'Playing from', title: 'Autoplay' })
  })
})

describe('nextFromTitle', () => {
  it('names where the rest of the queue comes from, and says Next up without a name', () => {
    expect(nextFromTitle({ type: 'album', id: 'a', title: 'Blue' })).toBe('Next from: Blue')
    expect(nextFromTitle({ type: 'liked', id: null, title: null })).toBe('Next from: Liked Songs')
    expect(nextFromTitle({ type: 'other', id: null, title: null })).toBe('Next up')
    expect(nextFromTitle(null)).toBe('Next up')
  })
})

describe('previousFromTitle', () => {
  it('names where the previous entries come from, and says Previous without a name', () => {
    expect(previousFromTitle({ type: 'album', id: 'a', title: 'Blue' })).toBe('Previous from: Blue')
    expect(previousFromTitle({ type: 'liked', id: null, title: null })).toBe('Previous from: Liked Songs')
    expect(previousFromTitle({ type: 'other', id: null, title: null })).toBe('Previous')
    expect(previousFromTitle(null)).toBe('Previous')
  })
})

describe('isOtherContext', () => {
  it('compares the kind and id of a list with the session\'s', () => {
    const album = { type: 'album' as const, id: 'a' }
    expect(isOtherContext(album, { type: 'liked', id: null })).toBe(true)
    expect(isOtherContext(album, { type: 'album', id: 'b' })).toBe(true)
    expect(isOtherContext(album, null)).toBe(true)
    expect(isOtherContext(album, { type: 'album', id: 'a' })).toBe(false)
    expect(isOtherContext({ type: 'liked', id: null }, { type: 'liked', id: null })).toBe(false)
    expect(isOtherContext(null, album)).toBe(false)
  })
})

describe('collectionPlayback', () => {
  const album = { type: 'album' as const, id: 'a' }
  const current = { trackId: 't1', state: 'ready' as const }
  const session = { context: album, current, playing: true }

  it('follows the collection the session plays from, and no other', () => {
    expect(collectionPlayback(album, session)).toBe('playing')
    expect(collectionPlayback(album, { ...session, playing: false })).toBe('paused')
    expect(collectionPlayback({ type: 'album', id: 'b' }, session)).toBeNull()
    expect(collectionPlayback(album, { ...session, context: null })).toBeNull()
    expect(collectionPlayback(album, { ...session, current: null })).toBeNull()
    expect(collectionPlayback(null, session)).toBeNull()
  })

  it('starts the collection again once Autoplay carries on, or its song could not be had', () => {
    expect(collectionPlayback(album, { ...session, current: { ...current, autoplay: true } })).toBeNull()
    expect(collectionPlayback(album, { ...session, current: { ...current, state: 'failed' } })).toBeNull()
  })

  it('resumes only a song among those shown, and pauses whichever plays', () => {
    const paused = { ...session, playing: false }
    expect(collectionPlayback(album, paused, [{ id: 't1' }])).toBe('paused')
    expect(collectionPlayback(album, paused, [{ id: 't2' }])).toBeNull()
    expect(collectionPlayback(album, session, [{ id: 't2' }])).toBe('playing')
  })
})
