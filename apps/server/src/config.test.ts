import { afterEach, describe, expect, it } from 'vitest'
import { getConfig, resetConfig } from './config.js'

describe('config', () => {
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    PUBLIC_URL: process.env.PUBLIC_URL,
    SQUIRMY_IOS_APP_CLIP_BRIDGE_URL: process.env.SQUIRMY_IOS_APP_CLIP_BRIDGE_URL,
    SQUIRMY_SUPERVISED: process.env.SQUIRMY_SUPERVISED,
  }
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    resetConfig()
  })

  // docs/server/troubleshooting.md quotes this message.
  it('says DATABASE_URL is required when it is missing or empty', () => {
    delete process.env.DATABASE_URL
    resetConfig()
    expect(() => getConfig()).toThrow('DATABASE_URL is required')
    process.env.DATABASE_URL = ''
    resetConfig()
    expect(() => getConfig()).toThrow('DATABASE_URL is required')
  })

  // compose.yaml passes PUBLIC_URL through as ${PUBLIC_URL:-}, which is empty when it is not set.
  it('treats an empty PUBLIC_URL as not set and refuses one that is not a URL', () => {
    process.env.DATABASE_URL = 'postgres://localhost/squirmy'
    process.env.PUBLIC_URL = ''
    resetConfig()
    expect(getConfig().PUBLIC_URL).toBeUndefined()
    process.env.PUBLIC_URL = 'https://music.example.com'
    resetConfig()
    expect(getConfig().PUBLIC_URL).toBe('https://music.example.com')
    process.env.PUBLIC_URL = 'music.example.com'
    resetConfig()
    expect(() => getConfig()).toThrow()
  })

  it('parses SQUIRMY_SUPERVISED as a boolean flag', () => {
    process.env.DATABASE_URL = 'postgres://localhost/squirmy'
    delete process.env.SQUIRMY_SUPERVISED
    resetConfig()
    expect(getConfig().SQUIRMY_SUPERVISED).toBe(false)

    for (const value of ['', 'false', '0']) {
      process.env.SQUIRMY_SUPERVISED = value
      resetConfig()
      expect(getConfig().SQUIRMY_SUPERVISED).toBe(false)
    }

    for (const value of ['true', '1']) {
      process.env.SQUIRMY_SUPERVISED = value
      resetConfig()
      expect(getConfig().SQUIRMY_SUPERVISED).toBe(true)
    }

    process.env.SQUIRMY_SUPERVISED = 'yes'
    resetConfig()
    expect(() => getConfig()).toThrow()
  })

  it('validates SQUIRMY_IOS_APP_CLIP_BRIDGE_URL as a public HTTPS origin', () => {
    process.env.DATABASE_URL = 'postgres://localhost/squirmy'
    process.env.SQUIRMY_IOS_APP_CLIP_BRIDGE_URL = ''
    resetConfig()
    expect(getConfig().SQUIRMY_IOS_APP_CLIP_BRIDGE_URL).toBeUndefined()

    process.env.SQUIRMY_IOS_APP_CLIP_BRIDGE_URL = 'https://JAM.SQUIRMY.FM:443/'
    resetConfig()
    expect(getConfig().SQUIRMY_IOS_APP_CLIP_BRIDGE_URL).toBe('https://jam.squirmy.fm')

    for (const invalid of [
      'http://jam.squirmy.fm',
      'https://jam.squirmy.fm:8443',
      'https://jam.squirmy.fm/s',
      'https://jam.squirmy.fm?x=1',
      'https://user@jam.squirmy.fm',
      'https://localhost',
      'https://127.0.0.1',
      'https://music.local',
      'jam.squirmy.fm',
    ]) {
      process.env.SQUIRMY_IOS_APP_CLIP_BRIDGE_URL = invalid
      resetConfig()
      expect(() => getConfig(), invalid).toThrow('SQUIRMY_IOS_APP_CLIP_BRIDGE_URL')
    }
  })
})
