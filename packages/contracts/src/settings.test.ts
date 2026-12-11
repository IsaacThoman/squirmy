import { describe, expect, it } from 'vitest'
import {
  applyDolbyAtmosMode, DEFAULT_AUDIO_FORMATS, dolbyAtmosFromFormats, isDefaultStereoFormats, normalizeAudioFormats, parseUserSettings,
  ServerSettings, UpdateServerSettings, UpdateUserSettings, UserSettings,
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

  it('can change every stored setting', () => {
    const derived = new Set(['listenBrainzTokenSet', 'acoustIdKeySet', 'fanartKeySet', 'lastFmKeySet', 'ssoClientSecretSet', 'ssoCallbackUrl'])
    const patchable = Object.keys(UpdateServerSettings.shape)
    for (const key of Object.keys(ServerSettings.shape)) {
      if (!derived.has(key)) expect(patchable, key).toContain(key)
    }
    expect(Object.keys(UpdateUserSettings.shape).sort()).toEqual(Object.keys(UserSettings.shape).sort())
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
