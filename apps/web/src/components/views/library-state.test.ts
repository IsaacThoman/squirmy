import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matches, readLibraryLayout, sortFor, sortsFor, writeLibraryLayout } from './library-state'

describe('library sorts', () => {
  it('match the iOS app: recently played for All alone, no year for songs, none for artists and playlists', () => {
    expect(sortsFor('all')).toEqual(['played', 'recent', 'title', 'artist', 'year'])
    expect(sortsFor('albums')).toEqual(['recent', 'title', 'artist', 'year'])
    expect(sortsFor('songs')).toEqual(['recent', 'title', 'artist'])
    expect(sortsFor('artists')).toEqual([])
    expect(sortsFor('playlists')).toEqual([])
  })

  it('keep the order chosen where it applies, and fall back to the filter’s own default elsewhere', () => {
    expect(sortFor('all', null)).toBe('played')
    expect(sortFor('albums', null)).toBe('recent')
    expect(sortFor('albums', 'played')).toBe('recent')
    expect(sortFor('all', 'year')).toBe('year')
    expect(sortFor('albums', 'year')).toBe('year')
    expect(sortFor('songs', 'year')).toBe('recent')
    expect(sortFor('songs', 'title')).toBe('title')
  })
})

describe('matches', () => {
  it('finds every word, ignoring case and accents', () => {
    expect(matches('beyon blue', 'Blue Hour', 'Beyoncé')).toBe(true)
    expect(matches('blue night', 'Blue Hour')).toBe(false)
    expect(matches('', 'Anything')).toBe(true)
  })
})

describe('library preferences', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('keep the layout in this browser', () => {
    expect(readLibraryLayout()).toBe('grid')
    writeLibraryLayout('list')
    expect(readLibraryLayout()).toBe('list')
  })

  it('ignore what they do not know and storage that refuses', () => {
    localStorage.setItem('squirmy.library.layout', 'tiles')
    expect(readLibraryLayout()).toBe('grid')
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(() => writeLibraryLayout('list')).not.toThrow()
    expect(readLibraryLayout()).toBe('grid')
  })
})
