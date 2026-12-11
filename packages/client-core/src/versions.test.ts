import type { AcquirableFormat, AlbumVersion, AudioTier } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import {
  acquirableFormatDetail, acquirableFormatLabel, albumFormat, albumFormatChoices, albumNeedsPreparing, audioTierLabel, canChooseAlbumFormat,
  formatSpec, formatTitle, hasMultipleEditions, hasVersions, versionDetail, versionLabel, versionQuality, versionSongs, versionTier, versionTitle,
} from './versions.js'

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

  it('produces clean format titles and specs', () => {
    expect(formatTitle(lp.quality)).toBe('Hi-Res Lossless')
    expect(formatSpec(lp.quality)).toBe('FLAC · 24-bit/96 kHz')
    expect(formatTitle(remaster.quality)).toBe('MP3')
    expect(formatSpec(remaster.quality)).toBe('320 kbps')
    expect(formatTitle({ tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: 773_000 })).toBe('Dolby Atmos')
    expect(formatSpec({ tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: 773_000 })).toBe('E-AC-3 · 773 kbps')
    expect(formatTitle(remaster.quality, 'Master AAC')).toBe('Master AAC')
    expect(versionTier(lp.id)).toBe('hi_res_lossless')
    expect(versionTier(null)).toBeNull()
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

  it('shows the control from two versions or acquirable formats for requesters', () => {
    expect(hasVersions({ ownedVersions: [] })).toBe(false)
    expect(hasVersions({ ownedVersions: [lp] })).toBe(false)
    expect(hasVersions({ ownedVersions: [lp, remaster] })).toBe(true)
    expect(hasMultipleEditions([lp, { ...lp, id: '00000000-0000-4000-8000-000000000101:lossy' }])).toBe(false)
    expect(hasMultipleEditions([lp, remaster])).toBe(true)
    expect(canChooseAlbumFormat({ ownedVersions: [], canAcquireFormats: true }, { role: 'admin', canAcquire: false })).toBe(true)
    expect(canChooseAlbumFormat({ ownedVersions: [], canAcquireFormats: true }, { role: 'member', canAcquire: false })).toBe(false)
    expect(canChooseAlbumFormat({ ownedVersions: [lp, remaster], canAcquireFormats: false }, { role: 'member', canAcquire: false })).toBe(true)
  })
})

describe('albumFormat', () => {
  const version = (id: string, tier: AudioTier, owned = 10, bitrate: number | null = null): AlbumVersion => ({
    ...lp, id: `00000000-0000-4000-8000-00000000000${id}:${tier}`, trackCount: 10, ownedTrackCount: owned,
    quality: { tier, codec: tier === 'dolby_atmos' ? 'eac3' : tier === 'lossy' ? 'mp3' : 'flac', sampleRate: 44_100, bitDepth: 16, bitrate },
  })
  const label = (album: Parameters<typeof albumFormat>[0]) => albumFormat(album)?.label ?? null

  it('says the best stereo format held for every song', () => {
    expect(label({ ownedVersions: [version('1', 'lossy', 10, 320_000), version('1', 'lossless')], versionId: null })).toBe('FLAC')
    expect(label({ ownedVersions: [version('1', 'lossy', 10, 128_000), version('2', 'lossy', 10, 318_000)], versionId: null })).toBe('MP3 320kbps')
    // Stereo always wins over Dolby Atmos on Automatic, even when Atmos has all songs and stereo is partial or lossy.
    expect(label({ ownedVersions: [version('1', 'dolby_atmos', 10, 768_000), version('1', 'lossy', 9, 320_000)], versionId: null })).toBe('MP3 320kbps')
  })

  it('leaves out a version missing songs while one has them all', () => {
    expect(label({ ownedVersions: [version('1', 'hi_res_lossless', 4), version('2', 'lossy', 10, 192_000)], versionId: null })).toBe('MP3 192kbps')
    expect(label({ ownedVersions: [version('1', 'lossy', 3, 128_000), version('2', 'lossless', 4)], versionId: null })).toBe('FLAC')
  })

  it('says the picked version, or the picked tier when unheld on demand', () => {
    const lossy = version('2', 'lossy', 10, 256_000)
    expect(albumFormat({ ownedVersions: [version('1', 'lossless'), lossy], versionId: lossy.id })).toEqual({ label: 'MP3 256kbps', accessibilityLabel: 'MP3, 256 kilobits per second' })
    expect(albumFormat({ ownedVersions: [], versionId: '00000000-0000-4000-8000-000000000101:hi_res_lossless' }))
      .toEqual({ label: 'Hi-Res Lossless', accessibilityLabel: 'Hi-Res Lossless' })
  })

  it('says Dolby Atmos when explicitly picked or when only Atmos is held', () => {
    const atmos = version('2', 'dolby_atmos', 10, 768_000)
    expect(albumFormat({ ownedVersions: [version('1', 'lossless'), atmos], versionId: atmos.id })).toEqual({ label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos' })
    expect(label({ ownedVersions: [atmos], versionId: null })).toBe('Dolby Atmos')
  })

  it('says the codec alone without a bitrate, and nothing for an album without versions', () => {
    expect(label({ ownedVersions: [version('1', 'lossy')], versionId: null })).toBe('MP3')
    expect(label({ ownedVersions: [], versionId: null })).toBeNull()
  })

  it('respects custom audioFormats priority and device Atmos capability', () => {
    const lossless = version('1', 'lossless', 10)
    const lossy = version('1', 'lossy', 10, 320_000)
    const atmos = version('1', 'dolby_atmos', 10, 768_000)
    const atmosThenLossy = [
      { tier: 'dolby_atmos' as const, acquireOnDemand: true },
      { tier: 'lossy' as const, acquireOnDemand: true },
      { tier: 'lossless' as const, acquireOnDemand: true },
      { tier: 'hi_res_lossless' as const, acquireOnDemand: false },
    ]
    expect(albumFormat({ ownedVersions: [lossless, lossy, atmos], versionId: null }, { audioFormats: atmosThenLossy })?.label).toBe('Dolby Atmos')
    expect(albumFormat({ ownedVersions: [lossless, lossy, atmos], versionId: null }, { audioFormats: atmosThenLossy, atmosCapable: false })?.label).toBe('MP3 320kbps')
    expect(albumFormat({ ownedVersions: [lossless, lossy], versionId: null }, { audioFormats: atmosThenLossy })?.label).toBe('MP3 320kbps')
  })
})

describe('albumFormatChoices', () => {
  const release = '00000000-0000-4000-8000-000000000101'
  const aac: AlbumVersion = {
    ...lp, id: `${release}:lossy`, disambiguation: null, releaseDate: '2026-01-01', format: 'Digital Media',
    label: 'Ninja Tune', catalogNumber: null, country: 'XW', trackCount: 11, ownedTrackCount: 10,
    quality: { tier: 'lossy', codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
  }
  const atmos: AlbumVersion = {
    ...aac, id: `${release}:dolby_atmos`, ownedTrackCount: 11,
    quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: 773_000 },
  }
  const remoteLossless: AcquirableFormat = {
    tier: 'lossless', versionId: `${release}:lossless`, label: null,
    quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null },
    trackCount: 11, ownedTrackCount: 0, missingTrackCount: 11, inFlight: false,
  }

  it('merges owned and acquirable formats cleanly on a single edition, stereo before spatial', () => {
    const groups = albumFormatChoices({ ownedVersions: [atmos, aac], versionId: aac.id }, [remoteLossless])
    expect(groups.map(group => ({ id: group.id, heading: group.heading, choices: group.choices.map(c => ({ title: c.title, subtitle: c.subtitle, checked: c.checked, pick: c.pick })) }))).toEqual([
      { id: 'automatic', heading: null, choices: [{ title: 'Automatic', subtitle: 'Best stereo', checked: false, pick: null }] },
      {
        id: 'stereo', heading: 'Stereo', choices: [
          { title: 'Lossless', subtitle: 'FLAC · 16-bit/44.1 kHz · On demand', checked: false, pick: { versionId: `${release}:lossless` } },
          { title: 'AAC', subtitle: '320 kbps · 10 of 11 on server', checked: true, pick: { versionId: aac.id } },
        ],
      },
      { id: 'spatial', heading: 'Spatial', choices: [{ title: 'Dolby Atmos', subtitle: 'E-AC-3 · 773 kbps · On server', checked: false, pick: { versionId: atmos.id } }] },
    ])
  })

  it('groups by edition when multiple distinct editions are held', () => {
    const groups = albumFormatChoices({ ownedVersions: [lp, remaster], versionId: null })
    expect(groups.map(group => ({ heading: group.heading, subheading: group.subheading, titles: group.choices.map(c => c.title) }))).toEqual([
      { heading: null, subheading: null, titles: ['Automatic'] },
      { heading: '1973 · 12" Vinyl', subheading: 'Harvest · SHVL 804 · GB', titles: ['Hi-Res Lossless'] },
      { heading: '2011 remaster', subheading: '2011 CD · EMI', titles: ['MP3'] },
    ])
  })

  it('keeps an unheld picked tier visible while acquirable formats are still loading', () => {
    const groups = albumFormatChoices({ ownedVersions: [], versionId: `${release}:lossless` })
    expect(groups.map(group => ({ id: group.id, choices: group.choices.map(c => ({ title: c.title, checked: c.checked })) }))).toEqual([
      { id: 'automatic', choices: [{ title: 'Automatic', checked: false }] },
      { id: 'stereo', choices: [{ title: 'Lossless', checked: true }] },
    ])
  })
})

describe('albumNeedsPreparing', () => {
  const release = '00000000-0000-4000-8000-000000000101'
  const aac: AlbumVersion = {
    ...lp, id: `${release}:lossy`, trackCount: 11, ownedTrackCount: 11,
    quality: { tier: 'lossy', codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
  }
  const partialAtmos: AlbumVersion = {
    ...aac, id: `${release}:dolby_atmos`, ownedTrackCount: 3,
    quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: 784_000 },
  }
  const fullAtmos: AlbumVersion = { ...partialAtmos, ownedTrackCount: 11 }
  const requester = { role: 'member' as const, canAcquire: true }
  const viewer = { role: 'member' as const, canAcquire: false }

  it('asks the server to prepare when a picked format is missing or partial for a requester', () => {
    expect(albumNeedsPreparing({ ownedVersions: [aac, partialAtmos], versionId: partialAtmos.id, canAcquireFormats: true }, requester)).toBe(true)
    expect(albumNeedsPreparing({ ownedVersions: [aac], versionId: `${release}:lossless`, canAcquireFormats: true }, requester)).toBe(true)
    expect(albumNeedsPreparing({ ownedVersions: [aac, fullAtmos], versionId: fullAtmos.id, canAcquireFormats: true }, requester)).toBe(false)
    expect(albumNeedsPreparing({ ownedVersions: [aac, partialAtmos], versionId: aac.id, canAcquireFormats: true }, requester)).toBe(false)
    expect(albumNeedsPreparing({ ownedVersions: [aac, partialAtmos], versionId: partialAtmos.id, canAcquireFormats: true }, viewer)).toBe(false)
    expect(albumNeedsPreparing({ ownedVersions: [aac, partialAtmos], versionId: partialAtmos.id, canAcquireFormats: false }, requester)).toBe(false)
  })

  it('asks the server to prepare on Automatic when only Dolby Atmos is held unless Atmos is preferred', () => {
    expect(albumNeedsPreparing({ ownedVersions: [fullAtmos], versionId: null, canAcquireFormats: true }, requester)).toBe(true)
    expect(albumNeedsPreparing({ ownedVersions: [fullAtmos], versionId: null, canAcquireFormats: true }, requester, { preferAtmos: true })).toBe(false)
    expect(albumNeedsPreparing({ ownedVersions: [aac, fullAtmos], versionId: null, canAcquireFormats: true }, requester)).toBe(false)
  })

  it('asks the server to prepare when a higher-priority audioFormats rule acquires on demand', () => {
    const atmosFirst = [
      { tier: 'dolby_atmos' as const, acquireOnDemand: true },
      { tier: 'lossy' as const, acquireOnDemand: true },
      { tier: 'lossless' as const, acquireOnDemand: true },
      { tier: 'hi_res_lossless' as const, acquireOnDemand: false },
    ]
    // Album holds AAC only: Atmos-capable device waits for server to try Atmos; non-Atmos skips Atmos and plays AAC.
    expect(albumNeedsPreparing({ ownedVersions: [aac], versionId: null, canAcquireFormats: true }, requester, { audioFormats: atmosFirst, atmosCapable: true })).toBe(true)
    expect(albumNeedsPreparing({ ownedVersions: [aac], versionId: null, canAcquireFormats: true }, requester, { audioFormats: atmosFirst, atmosCapable: false })).toBe(false)
    // Album already holds complete Atmos: no preparing needed.
    expect(albumNeedsPreparing({ ownedVersions: [aac, fullAtmos], versionId: null, canAcquireFormats: true }, requester, { audioFormats: atmosFirst, atmosCapable: true })).toBe(false)
    // Custom format choice subtitle reflects custom ordering.
    const groups = albumFormatChoices({ ownedVersions: [aac], versionId: null }, undefined, { audioFormats: atmosFirst })
    expect(groups[0]?.choices[0]?.subtitle).toBe('Your format order')
  })
})
