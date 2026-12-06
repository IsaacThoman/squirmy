import type { AlbumVersion, AudioTier } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { acquirableFormatDetail, acquirableFormatLabel, albumFormat, audioTierLabel, hasVersions, versionDetail, versionLabel, versionQuality, versionSongs, versionTitle } from './versions.js'

const lp: AlbumVersion = {
  id: '00000000-0000-4000-8000-000000000101:hi_res_lossless', title: 'The Dark Side of the Moon', disambiguation: null,
  releaseDate: '1973-03-01', country: 'GB', label: 'Harvest', catalogNumber: 'SHVL 804', format: '12" Vinyl', identified: true,
  trackCount: 10, ownedTrackCount: 10, quality: { tier: 'hi_res_lossless', codec: 'flac', sampleRate: 96_000, bitDepth: 24, bitrate: 3_000_000 },
}
const remaster: AlbumVersion = {
  ...lp, id: '00000000-0000-4000-8000-000000000102:lossy', disambiguation: '2011 remaster', releaseDate: '2011-09-26', format: 'CD',
  label: 'EMI', catalogNumber: null, country: null, ownedTrackCount: 9, quality: { tier: 'lossy', codec: 'mp3', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
}

describe('version labels', () => {
  it('names an edition by MusicBrainz’s note, else its year and media', () => {
    expect(versionTitle(lp)).toBe('1973 · 12" Vinyl')
    expect(versionDetail(lp)).toBe('Harvest · SHVL 804 · GB')
    expect(versionTitle(remaster)).toBe('2011 remaster')
    expect(versionDetail(remaster)).toBe('2011 CD · EMI')
    expect(versionTitle({ ...lp, identified: false })).toBe('Unidentified edition')
    expect(versionDetail({ ...lp, identified: false })).toBeNull()
  })

  it('says how good the files are and how many songs it has', () => {
    expect(versionQuality(lp.quality)).toBe('Hi-Res Lossless · FLAC 24-bit/96 kHz')
    expect(versionQuality({ tier: 'lossless', codec: 'alac', sampleRate: 44_100, bitDepth: 16, bitrate: 800_000 })).toBe('Lossless · Apple Lossless 16-bit/44.1 kHz')
    expect(versionQuality({ tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: 16, bitrate: 768_000 })).toBe('Dolby Atmos · E-AC-3 · 768 kbps')
    expect(versionQuality(remaster.quality)).toBe('MP3 · 320 kbps')
    expect(versionSongs(lp)).toBe('10 songs')
    expect(versionSongs(remaster)).toBe('9 of 10 songs')
    expect(versionLabel(remaster)).toBe('2011 remaster — MP3 · 320 kbps')
  })

  it('formats acquirable format labels and statuses', () => {
    expect(acquirableFormatLabel({ label: null, quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null } })).toBe('Lossless · FLAC 16-bit/44.1 kHz')
    expect(acquirableFormatLabel({ label: 'Dolby Atmos Mix', quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: null } })).toBe('Dolby Atmos Mix')
    expect(acquirableFormatDetail({ ownedTrackCount: 0, missingTrackCount: 10, inFlight: false })).toBe('10 songs')
    expect(acquirableFormatDetail({ ownedTrackCount: 1, missingTrackCount: 9, inFlight: false })).toBe('9 songs to fetch')
    expect(acquirableFormatDetail({ ownedTrackCount: 10, missingTrackCount: 0, inFlight: false })).toBe('On server')
    expect(acquirableFormatDetail({ ownedTrackCount: 0, missingTrackCount: 10, inFlight: true })).toBe('Fetching…')
    expect(audioTierLabel('dolby_atmos')).toBe('Dolby Atmos')
    expect(audioTierLabel('hi_res_lossless')).toBe('Hi-Res Lossless')
  })

  it('shows the control from two versions', () => {
    expect(hasVersions({ ownedVersions: [] })).toBe(false)
    expect(hasVersions({ ownedVersions: [lp] })).toBe(false)
    expect(hasVersions({ ownedVersions: [lp, remaster] })).toBe(true)
  })
})

describe('albumFormat', () => {
  const version = (id: string, tier: AudioTier, owned = 10, bitrate: number | null = null): AlbumVersion => ({
    ...lp, id: `00000000-0000-4000-8000-00000000000${id}:${tier}`, trackCount: 10, ownedTrackCount: owned,
    quality: { tier, codec: tier === 'dolby_atmos' ? 'eac3' : tier === 'lossy' ? 'mp3' : 'flac', sampleRate: 44_100, bitDepth: 16, bitrate },
  })
  const label = (album: Parameters<typeof albumFormat>[0]) => albumFormat(album)?.label ?? null

  it('says the best format held for every song', () => {
    expect(label({ ownedVersions: [version('1', 'lossy', 10, 320_000), version('1', 'lossless')], versionId: null })).toBe('FLAC')
    expect(label({ ownedVersions: [version('1', 'lossy', 10, 128_000), version('2', 'lossy', 10, 318_000)], versionId: null })).toBe('MP3 320kbps')
  })

  it('leaves out a version missing songs while one has them all', () => {
    expect(label({ ownedVersions: [version('1', 'hi_res_lossless', 4), version('2', 'lossy', 10, 192_000)], versionId: null })).toBe('MP3 192kbps')
    expect(label({ ownedVersions: [version('1', 'lossy', 3, 128_000), version('2', 'lossless', 4)], versionId: null })).toBe('FLAC')
  })

  it('says the picked version', () => {
    const lossy = version('2', 'lossy', 10, 256_000)
    expect(albumFormat({ ownedVersions: [version('1', 'lossless'), lossy], versionId: lossy.id })).toEqual({ label: 'MP3 256kbps', accessibilityLabel: 'MP3, 256 kilobits per second' })
  })

  it('says Dolby Atmos for a picked or best Atmos version', () => {
    const atmos = version('2', 'dolby_atmos', 10, 768_000)
    expect(albumFormat({ ownedVersions: [version('1', 'lossless'), atmos], versionId: atmos.id })).toEqual({ label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos' })
    expect(label({ ownedVersions: [atmos], versionId: null })).toBe('Dolby Atmos')
  })

  it('says the codec alone without a bitrate, and nothing for an album without versions', () => {
    expect(label({ ownedVersions: [version('1', 'lossy')], versionId: null })).toBe('MP3')
    expect(label({ ownedVersions: [], versionId: null })).toBeNull()
  })
})
