import { describe, expect, it } from 'vitest'
import { parseMakeOptions } from './make.mjs'

describe('parseMakeOptions', () => {
  it('keeps prebuild enabled by default and forwards Forge arguments', () => {
    expect(parseMakeOptions(['--arch=arm64'], {})).toEqual({
      skipPrebuild: false,
      forwarded: ['--arch=arm64'],
    })
  })

  it('skips prebuild and strips --skip-prebuild from forwarded Forge arguments', () => {
    expect(parseMakeOptions(['--skip-prebuild', '--platform=win32', '--arch=x64'], {})).toEqual({
      skipPrebuild: true,
      forwarded: ['--platform=win32', '--arch=x64'],
    })
  })

  it('skips prebuild when SQUIRMY_SKIP_DESKTOP_PREBUILD=1 is set', () => {
    expect(parseMakeOptions(['--arch=x64'], { SQUIRMY_SKIP_DESKTOP_PREBUILD: '1' })).toEqual({
      skipPrebuild: true,
      forwarded: ['--arch=x64'],
    })
  })
})
