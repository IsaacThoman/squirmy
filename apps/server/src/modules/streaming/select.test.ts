import type { StreamQuality } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albums, mediaFiles, releases, users, versionPicks } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot } from '../../test/factories.js'
import { buildPlaybackDescriptor } from './playback.js'
import { codecFamily, mimeFor, outputSampleRate, parseCodecs } from './profiles.js'
import { chooseProfile, selectFile } from './select.js'

const flac = { codec: 'FLAC', container: 'FLAC', relPath: 'a/01.flac', lossless: true, bitrate: 900_000 }
const mp3 = (kbps: number) => ({ codec: 'MPEG 1 Layer 3', container: 'MPEG', relPath: 'a/01.mp3', lossless: false, bitrate: kbps * 1000 })
const vorbis = (kbps: number) => ({ codec: 'Vorbis I', container: 'Ogg', relPath: 'a/01.ogg', lossless: false, bitrate: kbps * 1000 })
const alac = { codec: 'ALAC', container: 'M4A/isom', relPath: 'a/01.m4a', lossless: true, bitrate: 800_000 }
const atmos = { codec: 'ec-3', container: 'mp4', relPath: 'a/01.m4a', lossless: false, bitrate: 768_000 }

describe('profile decisions', () => {
  const browser = parseCodecs(undefined)
  const avPlayer = parseCodecs('aac,alac,mp3,flac,wav,aiff')
  const legacy = parseCodecs('mp3')

  it.each<[string, Parameters<typeof chooseProfile>[0], StreamQuality, ReadonlySet<string>, string]>([
    ['lossless original, browser', flac, 'original', browser, 'original'],
    ['lossless high with opus', flac, 'high', browser, 'opus_192'],
    ['lossless high without opus', flac, 'high', avPlayer, 'aac_256'],
    ['lossless data saver with opus', flac, 'data_saver', browser, 'opus_96'],
    ['lossless data saver without opus', flac, 'data_saver', avPlayer, 'mp3_192'],
    ['lossless original, client without flac', flac, 'original', parseCodecs('aac,mp3'), 'aac_256'],
    ['lossless original, opus client without flac', flac, 'original', parseCodecs('opus,aac,mp3'), 'opus_192'],
    ['alac original on AVPlayer', alac, 'original', avPlayer, 'original'],
    ['alac original, mp3-only client', alac, 'original', legacy, 'mp3_320'],
    ['192k mp3 asked high: already enough', mp3(192), 'high', browser, 'original'],
    ['320k mp3 asked high: smaller transcode', mp3(320), 'high', browser, 'opus_192'],
    ['192k mp3 data saver without opus: already enough', mp3(192), 'data_saver', avPlayer, 'original'],
    ['192k mp3 data saver with opus', mp3(192), 'data_saver', browser, 'opus_96'],
    ['96k mp3 data saver with opus: already enough', mp3(96), 'data_saver', browser, 'original'],
    ['160k vorbis on AVPlayer, high: smallest profile that holds it', vorbis(160), 'high', avPlayer, 'mp3_192'],
    ['96k vorbis on an aac-only client', vorbis(96), 'original', parseCodecs('aac'), 'aac_256'],
    ['320k vorbis on AVPlayer', vorbis(320), 'original', avPlayer, 'aac_256'],
  ])('%s', (_name, file, quality, codecs, expected) => {
    expect(chooseProfile(file, quality, codecs)).toBe(expected)
  })

  it('negotiates originals and remuxes independently of the lossy encoder', () => {
    const containers = 'fmp4'
    const mse = parseCodecs('aac,flac,mp3')
    expect(chooseProfile(mp3(320), 'original', mse, { containers })).toBe('original')
    expect(chooseProfile(mp3(320), 'original', parseCodecs('aac,mp3_mp4'), { containers })).toBe('copy_mp4')
    expect(chooseProfile(mp3(320), 'original', parseCodecs('aac'), { containers })).toBe('aac_mp4_256')
    expect(chooseProfile(mp3(128), 'high', mse, { containers })).toBe('original')
    expect(chooseProfile(mp3(320), 'high', mse, { containers })).toBe('aac_mp4_256')
    expect(chooseProfile(flac, 'data_saver', mse, { containers, engine: 'mse' })).toBe('aac_mp4_160')
    expect(chooseProfile(flac, 'original', mse, { containers })).toBe('copy_mp4')
    expect(chooseProfile(alac, 'original', mse, { containers })).toBe('flac_mp4')
    expect(chooseProfile(alac, 'original', avPlayer, { containers, engine: 'native' })).toBe('original')
    expect(chooseProfile(flac, 'data_saver', avPlayer, { containers, engine: 'native' })).toBe('aac_mp4_160')
    expect(chooseProfile({ ...vorbis(96), codec: 'Opus' }, 'original', parseCodecs('aac,opus'), { containers, engine: 'mse' })).toBe('aac_mp4_256')
  })

  it('encodes Dolby Digital for clients that do not advertise it', () => {
    const native = parseCodecs('aac,alac,flac,mp3,opus,wav,aiff')
    for (const codec of ['eac3', 'E-AC-3', 'ac3', 'AC-3']) {
      for (const kbps of [192, 768]) {
        const source = { ...atmos, codec, bitrate: kbps * 1000 }
        for (const quality of ['original', 'high', 'data_saver'] as const) {
          for (const codecs of [browser, avPlayer, legacy]) expect(chooseProfile(source, quality, codecs)).not.toBe('original')
          for (const delivery of [{ engine: 'native' as const }, { engine: 'mse' as const }, {}]) {
            for (const codecs of [native, avPlayer, parseCodecs('aac,flac,mp3_mp4')]) {
              expect(chooseProfile(source, quality, codecs, { containers: 'fmp4', ...delivery })).not.toMatch(/^(original|copy_mp4)$/)
            }
          }
        }
      }
    }
  })

  it.each([['e-ac-3', 'eac3'], ['ec-3', 'eac3'], ['eac3', 'eac3'], ['EC3', 'eac3'], ['AC-3', 'ac3'], ['ac3', 'ac3']])('normalizes %s to %s', (codec, family) => {
    expect(codecFamily({ ...atmos, codec })).toBe(family)
  })

  it('serves native E-AC-3 directly at original quality', () => {
    const codecs = parseCodecs('eac3,aac,opus')
    const native = { containers: 'fmp4', engine: 'native' } as const
    expect(chooseProfile(atmos, 'original', codecs)).toBe('original')
    expect(chooseProfile(atmos, 'original', codecs, native)).toBe('original')
    expect(chooseProfile(atmos, 'original', parseCodecs('eac3'), { containers: 'fmp4' })).toBe('original')
    expect(chooseProfile(atmos, 'original', codecs, { ...native, engine: 'mse' })).toBe('aac_mp4_256')
    expect(chooseProfile(atmos, 'high', codecs, native)).toBe('opus_mp4_192')
    expect(chooseProfile(atmos, 'data_saver', codecs, native)).toBe('opus_mp4_96')
  })

  it('names codecs and content types', () => {
    expect(codecFamily(mp3(320))).toBe('mp3')
    expect(codecFamily({ codec: 'MPEG-4/AAC', container: 'M4A', relPath: 'x.m4a' })).toBe('aac')
    expect(codecFamily({ codec: 'PCM', container: 'AIFF', relPath: 'x.aif' })).toBe('aiff')
    expect(codecFamily({ codec: 'PCM', container: 'WAVE', relPath: 'x.wav' })).toBe('wav')
    expect(codecFamily({ codec: 'Opus', container: 'Ogg', relPath: 'x.opus' })).toBe('opus')
    expect(mimeFor({ relPath: 'a/B.FLAC' })).toBe('audio/flac')
    expect(mimeFor({ relPath: 'a/b.m4a' })).toBe('audio/mp4')
    expect(mimeFor({ relPath: 'a/b.opus' })).toBe('audio/ogg')
    expect(mimeFor({ relPath: 'a/b.xyz' })).toBe('application/octet-stream')
    expect([...parseCodecs(' FLAC, mp3 ,,')]).toEqual(['flac', 'mp3'])
  })

  it('converts DSD to PCM in the 44.1 kHz family before or after measurement', () => {
    const dsd = { container: 'dsf', sampleRate: 2_822_400, decodedRate: null }
    expect(outputSampleRate(dsd, 'flac_mp4')).toBe(88_200)
    expect(outputSampleRate({ ...dsd, decodedRate: 352_800 }, 'flac_mp4')).toBe(88_200)
    expect(outputSampleRate({ ...dsd, sampleRate: 5_644_800 }, 'flac_mp4')).toBe(176_400)
    expect(outputSampleRate({ ...dsd, decodedRate: 705_600 }, 'flac_mp4')).toBe(176_400)
  })
})

describe('file selection', () => {
  useTestDatabase()

  it('prefers the album, then the format priority order, then bitrate, and skips missing files', async () => {
    const root = await createLibraryRoot()
    const first = await createAlbum({ owned: true, rootId: root.id, tracks: [{ title: 'Song' }] })
    const second = await createAlbum({ tracks: [{ title: 'Song' }] })
    const recordingId = first.tracks[0]!.recordingId
    const addFile = async (relPath: string, values: Partial<typeof mediaFiles.$inferInsert>) => {
      const id = newId()
      await db.insert(mediaFiles).values({ id, rootId: root.id, relPath, size: 1, mtime: new Date(), container: 'MPEG', codec: 'MPEG 1 Layer 3', recordingId, ...values })
      return id
    }
    const lossyOnSecond = await addFile('b/320.mp3', { bitrate: 320_000, albumId: second.albumId })
    const lossy128 = await addFile('b/128.mp3', { bitrate: 128_000, albumId: first.albumId })
    const flacId = first.tracks[0]!.fileId!

    // Default format order puts lossy first, preferring higher bitrate when no album is specified.
    expect((await selectFile(recordingId, { quality: 'original' }))!.file.id).toBe(lossyOnSecond)
    expect((await selectFile(recordingId, { quality: 'original', albumId: second.albumId }))!.file.id).toBe(lossyOnSecond)
    expect((await selectFile(recordingId, { quality: 'original', albumId: first.albumId }))!.file.id).toBe(lossy128)
    // A user who ranks lossless first gets the FLAC ahead of either MP3.
    const [losslessUser] = await db.insert(users).values({
      id: newId(),
      username: 'lossless-first-user',
      usernameKey: 'lossless-first-user',
      passwordHash: 'x',
      settings: {
        audioFormats: [
          { tier: 'hi_res_lossless', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: true },
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'dolby_atmos', acquireOnDemand: false },
        ],
      },
    }).returning()
    expect((await selectFile(recordingId, { quality: 'original', userId: losslessUser!.id }))!.file.id).toBe(flacId)
    await db.update(mediaFiles).set({ missingSince: new Date() }).where(eq(mediaFiles.id, flacId))
    const fallback = await selectFile(recordingId, { quality: 'high', albumId: first.albumId, userId: losslessUser!.id })
    expect(fallback!.file.id).toBe(lossy128)
    expect(fallback!.profile).toBe('original')
    expect(await selectFile(newId(), { quality: 'original' })).toBeNull()
  })

  it('prefers the file on an album the client names by an id that lost a merge', async () => {
    const root = await createLibraryRoot()
    const studio = await createAlbum({ owned: true, rootId: root.id, tracks: [{ title: 'Song' }] })
    const compilation = await createAlbum({ tracks: [{ title: 'Song' }] })
    const recordingId = studio.tracks[0]!.recordingId
    const onCompilation = newId()
    await db.insert(mediaFiles).values({
      id: onCompilation, rootId: root.id, relPath: 'c/01.mp3', size: 1, mtime: new Date(), container: 'MPEG', codec: 'MPEG 1 Layer 3',
      bitrate: 320_000, recordingId, albumId: compilation.albumId,
    })
    // The queue entry still names the compilation's old id after a duplicate of it was merged away.
    const stale = (await createAlbum({ tracks: [{ title: 'Song' }] })).albumId
    await db.update(albums).set({ mergedIntoId: compilation.albumId }).where(eq(albums.id, stale))

    const descriptor = await buildPlaybackDescriptor(newId(), recordingId, { quality: 'original', albumId: stale })
    expect(descriptor.fileId).toBe(onCompilation)
    expect(descriptor.albumId).toBe(compilation.albumId)
  })

  it('ranks Dolby Atmos ahead of lossless on E-AC-3 devices by default, skips it when unsupported or off, and keeps the requested album first', async () => {
    const root = await createLibraryRoot()
    const stereo = await createAlbum({ owned: true, rootId: root.id, tracks: [{ title: 'Nightfall' }] })
    const other = await createAlbum({ tracks: [{ title: 'Nightfall' }] })
    const { recordingId, fileId } = stereo.tracks[0]!
    const atmosId = newId()
    const surroundFlacId = newId()
    await db.insert(mediaFiles).values([
      { ...atmos, id: atmosId, rootId: root.id, size: 1, mtime: new Date(), recordingId, albumId: other.albumId, channels: 6 },
      {
        id: surroundFlacId, rootId: root.id, relPath: 'c/5.1.flac', size: 1, mtime: new Date(), container: 'flac', codec: 'FLAC',
        lossless: true, sampleRate: 96_000, bitDepth: 24, bitrate: 4_600_000, channels: 6, recordingId, albumId: stereo.albumId,
      },
    ])
    const options = { quality: 'original', codecs: 'eac3,flac' } as const
    // By default (dolby_atmos ahead of lossless), Atmos wins on E-AC-3 devices unless the requested album holds stereo.
    expect(await selectFile(recordingId, options)).toMatchObject({ file: { id: atmosId }, profile: 'original' })
    expect(await selectFile(recordingId, { ...options, albumId: stereo.albumId })).toMatchObject({ file: { id: fileId } })
    // On a stereo-only device (no eac3), stereo FLAC beats both Dolby Atmos and higher-res 5.1 FLAC.
    expect(await selectFile(recordingId, { quality: 'original', codecs: 'flac' })).toMatchObject({ file: { id: fileId }, profile: 'original' })

    // When a user turns Dolby Atmos off, stereo beats both Dolby Atmos and higher-res 5.1 FLAC.
    const [offUser] = await db.insert(users).values({ id: newId(), username: 'atmos-off-user', usernameKey: 'atmos-off-user', passwordHash: 'x', settings: { dolbyAtmos: 'off' } }).returning()
    expect(await selectFile(recordingId, { ...options, userId: offUser!.id })).toMatchObject({ file: { id: fileId }, profile: 'original' })

    // When a user explicitly enables automatic Dolby Atmos, Atmos wins unless the requested album holds stereo.
    const [user] = await db.insert(users).values({ id: newId(), username: 'atmos-user', usernameKey: 'atmos-user', passwordHash: 'x', settings: { dolbyAtmos: 'auto' } }).returning()
    expect(await selectFile(recordingId, { ...options, userId: user!.id })).toMatchObject({ file: { id: atmosId }, profile: 'original' })
    expect(await selectFile(recordingId, { ...options, userId: user!.id, albumId: stereo.albumId })).toMatchObject({ file: { id: fileId } })
  })

  it('honors an album tier pick even when the matching tier file sits on another release of that album', async () => {
    const root = await createLibraryRoot()
    const album = await createAlbum({ owned: true, rootId: root.id, tracks: [{ title: 'Nicole Kidman' }] })
    const { recordingId } = album.tracks[0]!
    const otherReleaseId = newId()
    await db.insert(releases).values({ id: otherReleaseId, albumId: album.albumId, title: 'Digital Edition' })
    const atmosId = newId()
    await db.insert(mediaFiles).values({
      ...atmos, id: atmosId, rootId: root.id, size: 1, mtime: new Date(),
      recordingId, albumId: album.albumId, releaseId: otherReleaseId, channels: 6,
    })
    const [user] = await db.insert(users).values({ id: newId(), username: 'tier-pick-user', usernameKey: 'tier-pick-user', passwordHash: 'x' }).returning()
    await db.insert(versionPicks).values({
      userId: user!.id, entityType: 'album', entityId: album.albumId, releaseId: album.releaseId, tier: 'dolby_atmos',
    })

    const selected = await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'eac3,flac,aac', userId: user!.id })
    expect(selected).toMatchObject({ file: { id: atmosId, codec: 'ec-3' }, profile: 'original' })
  })

  it('ranks owned files by the user’s prioritized audioFormats and guards Atmos by device and quality', async () => {
    const root = await createLibraryRoot()
    const album = await createAlbum({ owned: true, rootId: root.id, tracks: [{ title: 'Multi Tier' }] })
    const { recordingId, fileId: flacId } = album.tracks[0]!
    const aacId = newId()
    const atmosId = newId()
    const hiResId = newId()
    await db.insert(mediaFiles).values([
      {
        id: aacId, rootId: root.id, relPath: 'm/01.m4a', size: 1, mtime: new Date(),
        container: 'mp4', codec: 'aac', lossless: false, bitrate: 320_000, channels: 2, recordingId, albumId: album.albumId,
      },
      {
        ...atmos, id: atmosId, rootId: root.id, relPath: 'm/01-atmos.m4a', size: 1, mtime: new Date(),
        channels: 6, recordingId, albumId: album.albumId,
      },
      {
        id: hiResId, rootId: root.id, relPath: 'm/01-hires.flac', size: 1, mtime: new Date(),
        container: 'flac', codec: 'FLAC', lossless: true, sampleRate: 96_000, bitDepth: 24, bitrate: 4_000_000, channels: 2, recordingId, albumId: album.albumId,
      },
    ])

    // Priority: Dolby Atmos > Lossy > Lossless > Hi-Res Lossless
    const [user] = await db.insert(users).values({
      id: newId(),
      username: 'priority-user',
      usernameKey: 'priority-user',
      passwordHash: 'x',
      settings: {
        audioFormats: [
          { tier: 'dolby_atmos', acquireOnDemand: true },
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: true },
          { tier: 'hi_res_lossless', acquireOnDemand: false },
        ],
      },
    }).returning()

    // On an E-AC-3 device at original quality, Dolby Atmos wins.
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user!.id }))
      .toMatchObject({ file: { id: atmosId }, profile: 'original' })

    // On a stereo-only device (no eac3), Dolby Atmos is skipped and Lossy (AAC) beats Lossless & Hi-Res!
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'aac,flac', userId: user!.id }))
      .toMatchObject({ file: { id: aacId }, profile: 'original' })

    // At data_saver quality (even with eac3), Dolby Atmos is skipped and Lossy (AAC) wins over FLAC.
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'data_saver', codecs: 'eac3,aac,flac,opus', userId: user!.id }))
      .toMatchObject({ file: { id: aacId } })

    // Without AAC on disk, Lossless (16-bit FLAC) beats Hi-Res Lossless (24/96 FLAC) per user order!
    await db.update(mediaFiles).set({ missingSince: new Date() }).where(eq(mediaFiles.id, aacId))
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'aac,flac', userId: user!.id }))
      .toMatchObject({ file: { id: flacId }, profile: 'original' })

    // Explicit per-song version pick still overrides global audioFormats.
    await db.insert(versionPicks).values({
      userId: user!.id, entityType: 'recording', entityId: recordingId, releaseId: album.releaseId, tier: 'hi_res_lossless',
    })
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user!.id }))
      .toMatchObject({ file: { id: hiResId }, profile: 'original' })
  })

  it('prefers a higher-priority stereo copy on another release when the requested album only holds Dolby Atmos', async () => {
    const root = await createLibraryRoot()
    const album = await createAlbum({ tracks: [{ title: 'Cannibalism' }] })
    const single = await createAlbum({ tracks: [{ title: 'Cannibalism' }] })
    const { recordingId } = album.tracks[0]!
    const albumAtmosId = newId()
    const singleAacId = newId()
    await db.insert(mediaFiles).values([
      {
        ...atmos, id: albumAtmosId, rootId: root.id, relPath: 'album/03-atmos.m4a', size: 1, mtime: new Date(),
        channels: 6, recordingId, albumId: album.albumId, releaseId: album.releaseId,
      },
      {
        id: singleAacId, rootId: root.id, relPath: 'single/01.m4a', size: 1, mtime: new Date(),
        container: 'mp4', codec: 'aac', lossless: false, bitrate: 320_000, channels: 2,
        recordingId, albumId: single.albumId, releaseId: single.releaseId,
      },
    ])

    const [atmosLast] = await db.insert(users).values({
      id: newId(),
      username: 'atmos-last-cross-album',
      usernameKey: 'atmos-last-cross-album',
      passwordHash: 'x',
      settings: {
        audioFormats: [
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: false },
          { tier: 'hi_res_lossless', acquireOnDemand: false },
          { tier: 'dolby_atmos', acquireOnDemand: true },
        ],
      },
    }).returning()

    const [atmosFirst] = await db.insert(users).values({
      id: newId(),
      username: 'atmos-first-cross-album',
      usernameKey: 'atmos-first-cross-album',
      passwordHash: 'x',
      settings: {
        audioFormats: [
          { tier: 'dolby_atmos', acquireOnDemand: true },
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: false },
          { tier: 'hi_res_lossless', acquireOnDemand: false },
        ],
      },
    }).returning()

    const atmosOptions = { albumId: album.albumId, quality: 'original', codecs: 'eac3,aac,flac' } as const

    // Atmos ranked last: the single's stereo AAC beats the album's Dolby Atmos.
    expect(await selectFile(recordingId, { ...atmosOptions, userId: atmosLast!.id }))
      .toMatchObject({ file: { id: singleAacId }, profile: 'original' })

    // Default order (lossy > dolby_atmos): the single's stereo AAC still beats the album's Atmos.
    expect(await selectFile(recordingId, atmosOptions))
      .toMatchObject({ file: { id: singleAacId }, profile: 'original' })

    // Atmos ranked first on an Atmos-capable device at original quality: the album's Atmos wins.
    expect(await selectFile(recordingId, { ...atmosOptions, userId: atmosFirst!.id }))
      .toMatchObject({ file: { id: albumAtmosId }, profile: 'original' })

    // Non-Atmos device or non-original quality: the single's stereo AAC beats the album's ineligible Atmos even when Atmos is ranked first.
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'original', codecs: 'aac,flac', userId: atmosFirst!.id }))
      .toMatchObject({ file: { id: singleAacId }, profile: 'original' })
    expect(await selectFile(recordingId, { albumId: album.albumId, quality: 'high', codecs: 'eac3,aac,flac', userId: atmosFirst!.id }))
      .toMatchObject({ file: { id: singleAacId } })

    // Explicit album pick for lossy honors the single's AAC even when global audioFormats ranks Atmos first.
    await db.insert(versionPicks).values({
      userId: atmosFirst!.id, entityType: 'album', entityId: album.albumId, releaseId: album.releaseId, tier: 'lossy',
    })
    expect(await selectFile(recordingId, { ...atmosOptions, userId: atmosFirst!.id }))
      .toMatchObject({ file: { id: singleAacId }, profile: 'original' })

    // Explicit album pick for Dolby Atmos honors the album's Atmos even when global audioFormats ranks Atmos last.
    await db.insert(versionPicks).values({
      userId: atmosLast!.id, entityType: 'album', entityId: album.albumId, releaseId: album.releaseId, tier: 'dolby_atmos',
    })
    expect(await selectFile(recordingId, { ...atmosOptions, userId: atmosLast!.id }))
      .toMatchObject({ file: { id: albumAtmosId }, profile: 'original' })

    // Once the album holds a stereo copy of its own, album match still beats another release's stereo quality.
    const albumFlacId = newId()
    await db.insert(mediaFiles).values({
      id: albumFlacId, rootId: root.id, relPath: 'album/03.flac', size: 1, mtime: new Date(),
      container: 'flac', codec: 'FLAC', lossless: true, sampleRate: 44_100, bitDepth: 16, bitrate: 900_000, channels: 2,
      recordingId, albumId: album.albumId, releaseId: album.releaseId,
    })
    await db.delete(versionPicks).where(eq(versionPicks.userId, atmosLast!.id))
    expect(await selectFile(recordingId, { ...atmosOptions, userId: atmosLast!.id }))
      .toMatchObject({ file: { id: albumFlacId }, profile: 'original' })
  })
})
