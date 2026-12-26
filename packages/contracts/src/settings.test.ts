import { describe, expect, it } from 'vitest'
import {
  applyDolbyAtmosMode, changeEqualizerProfiles, DEFAULT_AUDIO_FORMATS, dolbyAtmosFromFormats, EqualizerProfile,
  EqualizerProfileInput, isDefaultStereoFormats, isParametricEqualizerProfile, MAX_PARAMETRIC_FILTERS, MOST_PLAYED_WINDOWS,
  mostPlayedWindowDays, normalizeAudioFormats, parseUserSettings, ServerSettings, UpdateServerSettings, UpdateUserSettings, UserSettings,
} from './settings.js'

describe('settings patches', () => {
  it('never fills in keys the caller left out', () => {
    expect(UpdateServerSettings.parse({ deezerEnabled: false })).toEqual({ deezerEnabled: false })
    expect(UpdateServerSettings.parse({})).toEqual({})
    expect(UpdateUserSettings.parse({ normalization: 'off' })).toEqual({ normalization: 'off' })
  })

  it('defaults adaptive quality on and preserves an explicit opt-out', () => {
    expect(UserSettings.parse({}).adaptiveQuality).toBe(true)
    expect(UserSettings.parse({ adaptiveQuality: false }).adaptiveQuality).toBe(false)
    expect(UpdateUserSettings.parse({ adaptiveQuality: false })).toEqual({ adaptiveQuality: false })
    expect(UpdateUserSettings.safeParse({ adaptiveQuality: 'false' }).success).toBe(false)
  })

  it('defaults mostPlayedWindow to 90d and validates every supported window', () => {
    expect(UserSettings.parse({}).mostPlayedWindow).toBe('90d')
    for (const window of MOST_PLAYED_WINDOWS) {
      expect(UserSettings.parse({ mostPlayedWindow: window }).mostPlayedWindow).toBe(window)
      expect(UpdateUserSettings.parse({ mostPlayedWindow: window })).toEqual({ mostPlayedWindow: window })
    }
    expect(UpdateUserSettings.safeParse({ mostPlayedWindow: '14d' }).success).toBe(false)
    expect(mostPlayedWindowDays('7d')).toBe(7)
    expect(mostPlayedWindowDays('30d')).toBe(30)
    expect(mostPlayedWindowDays('90d')).toBe(90)
    expect(mostPlayedWindowDays('365d')).toBe(365)
    expect(mostPlayedWindowDays('all')).toBeNull()
  })

  it('defaults likedMilkdropPresets to empty, preserves exact IDs, deduplicates and validates patches', () => {
    expect(UserSettings.parse({}).likedMilkdropPresets).toEqual([])
    const trailingSpaceId = 'Flexi - truly soft piece of software - this is generic texturing (Jelly) '
    expect(UserSettings.parse({
      likedMilkdropPresets: [trailingSpaceId, 'martin - glass corridor', trailingSpaceId, '', '   ', 42],
    }).likedMilkdropPresets).toEqual([trailingSpaceId, 'martin - glass corridor'])
    expect(UserSettings.parse({ likedMilkdropPresets: 'garbage' }).likedMilkdropPresets).toEqual([])

    expect(UpdateUserSettings.parse({
      likedMilkdropPresets: [trailingSpaceId, 'martin - glass corridor', trailingSpaceId],
    })).toEqual({
      likedMilkdropPresets: [trailingSpaceId, 'martin - glass corridor'],
    })
    expect(UpdateUserSettings.safeParse({ likedMilkdropPresets: [''] }).success).toBe(false)
    expect(UpdateUserSettings.safeParse({ likedMilkdropPresets: ['   '] }).success).toBe(false)
    expect(UpdateUserSettings.safeParse({ likedMilkdropPresets: ['x'.repeat(241)] }).success).toBe(false)
    expect(UpdateUserSettings.safeParse({
      likedMilkdropPresets: Array.from({ length: 501 }, (_, i) => `preset-${i}`),
    }).success).toBe(false)
  })

  it('can change every stored setting except profiles with dedicated routes', () => {
    const derived = new Set(['listenBrainzTokenSet', 'acoustIdKeySet', 'fanartKeySet', 'lastFmKeySet', 'ssoClientSecretSet', 'ssoCallbackUrl'])
    const patchable = Object.keys(UpdateServerSettings.shape)
    for (const key of Object.keys(ServerSettings.shape)) {
      if (!derived.has(key)) expect(patchable, key).toContain(key)
    }
    expect(Object.keys(UpdateUserSettings.shape).sort()).toEqual(Object.keys(UserSettings.shape).filter(key => key !== 'equalizerProfiles').sort())
    expect(UpdateUserSettings.parse({ equalizerProfiles: [] })).toEqual({})
  })

  it('accepts ten finite EQ gains, an automatic or manual preamp and a single-line profile name', () => {
    const profile = { name: '  Studio 🎧  ', bandsDb: [-12, 0, 0.5, 3, 12, -7, 0, 1, 2, 3], preampDb: null }
    expect(EqualizerProfileInput.parse(profile)).toEqual({ ...profile, name: 'Studio 🎧' })
    for (const preampDb of [-12, 0, 6]) expect(EqualizerProfileInput.parse({ ...profile, preampDb }).preampDb).toBe(preampDb)
    for (const name of ['', ' ', 'a'.repeat(61), 'x\ny', 'x\0y', '\ud800']) {
      expect(EqualizerProfileInput.safeParse({ ...profile, name }).success).toBe(false)
    }
    for (const preampDb of [undefined, -12.5, 6.5, NaN, Infinity, '0']) {
      expect(EqualizerProfileInput.safeParse({ ...profile, preampDb }).success).toBe(false)
    }
    for (const gain of [-12.5, 12.5, '0', null, NaN, Infinity]) {
      expect(EqualizerProfileInput.safeParse({ ...profile, bandsDb: [gain, ...profile.bandsDb.slice(1)] }).success).toBe(false)
    }
    for (const bandsDb of [profile.bandsDb.slice(1), [...profile.bandsDb, 0]]) {
      expect(EqualizerProfileInput.safeParse({ ...profile, bandsDb }).success).toBe(false)
    }
  })

  it('accepts parametric EQ profiles with peaking and shelf filters and keeps graphic profiles compatible', () => {
    const parametric = {
      name: '  Sennheiser HD 650  ',
      mode: 'parametric' as const,
      preampDb: -6.4,
      source: 'AutoEq · oratory1990 · over-ear',
      filters: [
        { type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 },
        { type: 'peaking' as const, frequencyHz: 200, gainDb: -2.4, q: 1.4 },
        { type: 'highshelf' as const, frequencyHz: 10_000, gainDb: 1.8, q: 0.7, enabled: false },
      ],
    }
    const parsed = EqualizerProfileInput.parse(parametric)
    expect(parsed).toEqual({ ...parametric, name: 'Sennheiser HD 650' })
    expect(isParametricEqualizerProfile(parsed)).toBe(true)

    const graphic = EqualizerProfileInput.parse({ name: 'Car', bandsDb: Array(10).fill(0), preampDb: null })
    expect(isParametricEqualizerProfile(graphic)).toBe(false)

    const stored = EqualizerProfile.parse({ ...parsed, id: '01955555-5555-7555-8555-555555555555' })
    expect(isParametricEqualizerProfile(stored)).toBe(true)

    for (const preampDb of [-24, 0, 12, null]) {
      expect(EqualizerProfileInput.safeParse({ ...parametric, preampDb }).success).toBe(true)
    }
    for (const preampDb of [-24.5, 12.5, NaN]) {
      expect(EqualizerProfileInput.safeParse({ ...parametric, preampDb }).success).toBe(false)
    }
    expect(EqualizerProfileInput.safeParse({
      ...parametric,
      filters: Array.from({ length: MAX_PARAMETRIC_FILTERS + 1 }, () => parametric.filters[0]),
    }).success).toBe(false)
    expect(EqualizerProfileInput.safeParse({
      ...parametric,
      filters: [{ type: 'peaking', frequencyHz: 5, gainDb: 2, q: 1 }],
    }).success).toBe(false)
    expect(EqualizerProfileInput.safeParse({
      ...parametric,
      filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 25, q: 1 }],
    }).success).toBe(false)
    expect(EqualizerProfileInput.safeParse({
      ...parametric,
      filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 2, q: 0.05 }],
    }).success).toBe(false)
  })

  it('bounds the profile list without preventing edits or deletion at capacity', () => {
    const input = { name: 'Home', bandsDb: Array<number>(10).fill(0), preampDb: null }
    const profiles = Array.from({ length: 100 }, (_, i) => ({ ...input, id: String(i), name: String(i) }))
    const newId = () => 'new'
    expect(changeEqualizerProfiles(profiles, { kind: 'create', input }, newId)).toMatchObject({ code: 'too_many_equalizer_profiles' })
    expect(changeEqualizerProfiles(profiles, { kind: 'update', id: '0', input }, newId)).toMatchObject({
      equalizerProfiles: [{ ...input, id: '0' }, ...profiles.slice(1)],
    })
    expect(changeEqualizerProfiles(profiles, { kind: 'delete', id: '0' }, newId)).toEqual({ equalizerProfiles: profiles.slice(1) })
  })

  it('keeps the wantlist off unless an admin turns it on', () => {
    expect(ServerSettings.parse({}).wantlistEnabled).toBe(false)
    // New accounts wait for an admin, and people may delete their own, unless the admin says otherwise.
    expect(ServerSettings.parse({})).toMatchObject({ newAccounts: 'approval', accountDeletionEnabled: true, fileDownloads: 'off' })
    expect(UpdateServerSettings.safeParse({ newAccounts: 'invite' }).success).toBe(false)
    expect(UpdateServerSettings.parse({ fileDownloads: 'admins' })).toEqual({ fileDownloads: 'admins' })
    expect(UpdateServerSettings.safeParse({ fileDownloads: 'everyone' }).success).toBe(false)
    expect(ServerSettings.parse({ wantlistEnabled: true }).wantlistEnabled).toBe(true)
    expect(UpdateServerSettings.parse({ wantlistEnabled: true })).toEqual({ wantlistEnabled: true })
    expect(UpdateServerSettings.safeParse({ wantlistEnabled: 'yes' }).success).toBe(false)
  })

  it('takes only an http or https MusicBrainz address', () => {
    expect(UpdateServerSettings.parse({ musicBrainzBaseUrl: 'http://musicbrainz-mirror:5000' })).toEqual({ musicBrainzBaseUrl: 'http://musicbrainz-mirror:5000' })
    for (const bad of ['', 'http//mirror:5000', 'musicbrainz-mirror:5000', 'ftp://mirror/']) {
      expect(UpdateServerSettings.safeParse({ musicBrainzBaseUrl: bad }).success, bad).toBe(false)
    }
  })

  it('falls back to the public MusicBrainz server when a stored address is not usable', () => {
    expect(ServerSettings.parse({ musicBrainzBaseUrl: 'musicbrainz-mirror:5000' }).musicBrainzBaseUrl).toBe('https://musicbrainz.org')
    expect(ServerSettings.parse({ musicBrainzBaseUrl: 'https://mb.example.com/' }).musicBrainzBaseUrl).toBe('https://mb.example.com/')
  })

  it('asks for the openid scope and an http or https issuer', () => {
    expect(UpdateServerSettings.safeParse({ ssoScopes: 'openid profile email' }).success).toBe(true)
    expect(UpdateServerSettings.safeParse({ ssoScopes: 'profile email' }).success).toBe(false)
    expect(UpdateServerSettings.safeParse({ ssoIssuerUrl: 'javascript:alert(1)' }).success).toBe(false)
    expect(UpdateServerSettings.parse({ ssoIssuerUrl: null })).toEqual({ ssoIssuerUrl: null })
    expect(ServerSettings.parse({ ssoIssuerUrl: 'not a url' }).ssoIssuerUrl).toBeNull()
  })

  it('defaults, normalizes, and strictly validates prioritized audioFormats with dolbyAtmos compatibility', () => {
    const defaults = UserSettings.parse({})
    expect(defaults.audioFormats).toEqual(DEFAULT_AUDIO_FORMATS)
    expect(defaults.audioFormats).toEqual([
      { tier: 'lossy', acquireOnDemand: true },
      { tier: 'dolby_atmos', acquireOnDemand: true },
      { tier: 'lossless', acquireOnDemand: false },
      { tier: 'hi_res_lossless', acquireOnDemand: false },
    ])
    expect(defaults.dolbyAtmos).toBe('auto')
    expect(dolbyAtmosFromFormats(DEFAULT_AUDIO_FORMATS)).toBe('auto')
    expect(isDefaultStereoFormats(DEFAULT_AUDIO_FORMATS)).toBe(false)

    // Best-stereo-first acquisition order (all stereo on-demand, Atmos off) matches isDefaultStereoFormats.
    const bestStereo = [
      { tier: 'hi_res_lossless' as const, acquireOnDemand: true },
      { tier: 'lossless' as const, acquireOnDemand: true },
      { tier: 'lossy' as const, acquireOnDemand: true },
      { tier: 'dolby_atmos' as const, acquireOnDemand: false },
    ]
    expect(isDefaultStereoFormats(bestStereo)).toBe(true)
    expect(dolbyAtmosFromFormats(bestStereo)).toBe('off')

    // Legacy row with dolbyAtmos: 'auto' and no explicit audioFormats ranks Atmos first.
    const legacyAuto = parseUserSettings({ dolbyAtmos: 'auto' })
    expect(legacyAuto.dolbyAtmos).toBe('auto')
    expect(legacyAuto.audioFormats).toEqual([
      { tier: 'dolby_atmos', acquireOnDemand: true },
      { tier: 'lossy', acquireOnDemand: true },
      { tier: 'lossless', acquireOnDemand: false },
      { tier: 'hi_res_lossless', acquireOnDemand: false },
    ])

    // Legacy row with dolbyAtmos: 'off' and no explicit audioFormats ranks Atmos last.
    const legacyOff = parseUserSettings({ dolbyAtmos: 'off' })
    expect(legacyOff.dolbyAtmos).toBe('off')
    expect(legacyOff.audioFormats).toEqual([
      { tier: 'lossy', acquireOnDemand: true },
      { tier: 'lossless', acquireOnDemand: false },
      { tier: 'hi_res_lossless', acquireOnDemand: false },
      { tier: 'dolby_atmos', acquireOnDemand: true },
    ])

    // Forgiving normalization on read: deduplicates and fills missing tiers.
    expect(UserSettings.parse({
      audioFormats: [
        { tier: 'lossless', acquireOnDemand: true },
        { tier: 'lossless', acquireOnDemand: false },
        { tier: 'not_a_tier', acquireOnDemand: true },
      ],
    }).audioFormats).toEqual([
      { tier: 'lossless', acquireOnDemand: true },
      { tier: 'lossy', acquireOnDemand: true },
      { tier: 'dolby_atmos', acquireOnDemand: true },
      { tier: 'hi_res_lossless', acquireOnDemand: false },
    ])
    expect(normalizeAudioFormats('garbage')).toEqual(DEFAULT_AUDIO_FORMATS)

    // Strict PATCH validation requires every AudioTier exactly once.
    const custom = [
      { tier: 'dolby_atmos' as const, acquireOnDemand: true },
      { tier: 'lossy' as const, acquireOnDemand: true },
      { tier: 'lossless' as const, acquireOnDemand: true },
      { tier: 'hi_res_lossless' as const, acquireOnDemand: false },
    ]
    expect(UpdateUserSettings.parse({ audioFormats: custom })).toEqual({ audioFormats: custom })
    expect(UpdateUserSettings.safeParse({ audioFormats: custom.slice(0, 3) }).success).toBe(false)
    expect(UpdateUserSettings.safeParse({ audioFormats: [...custom.slice(0, 3), custom[0]!] }).success).toBe(false)
    expect(dolbyAtmosFromFormats(custom)).toBe('auto')
    expect(isDefaultStereoFormats(custom)).toBe(false)

    // Applying legacy dolbyAtmos mode moves dolby_atmos while keeping acquireOnDemand flags intact.
    const turnedOff = applyDolbyAtmosMode(custom, 'off')
    expect(turnedOff.map((rule) => rule.tier)).toEqual(['lossy', 'lossless', 'hi_res_lossless', 'dolby_atmos'])
    expect(turnedOff.find((rule) => rule.tier === 'dolby_atmos')?.acquireOnDemand).toBe(true)
    expect(dolbyAtmosFromFormats(turnedOff)).toBe('off')
  })
})
