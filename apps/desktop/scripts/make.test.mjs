import { describe, expect, it } from 'vitest'
import { parseMakeOptions } from './make.mjs'

describe('parseMakeOptions', () => {
  it('keeps prebuild and macOS DMG addon rebuild enabled by default', () => {
    expect(parseMakeOptions(['--arch=arm64'], {}, 'darwin')).toEqual({
      skipPrebuild: false,
      rebuildMacosDmgAddons: true,
      forwarded: ['--arch=arm64'],
    })
  })

  it('skips prebuild and strips --skip-prebuild from forwarded Forge arguments', () => {
    expect(parseMakeOptions(['--skip-prebuild', '--platform=win32', '--arch=x64'], {}, 'win32')).toEqual({
      skipPrebuild: true,
      rebuildMacosDmgAddons: false,
      forwarded: ['--platform=win32', '--arch=x64'],
    })
  })

  it('skips macOS DMG addon rebuild on native Node 24 when SQUIRMY_SKIP_DESKTOP_PREBUILD=1', () => {
    expect(parseMakeOptions(['--arch=x64'], { SQUIRMY_SKIP_DESKTOP_PREBUILD: '1' }, 'darwin')).toEqual({
      skipPrebuild: true,
      rebuildMacosDmgAddons: false,
      forwarded: ['--arch=x64'],
    })
  })

  it('still rebuilds macOS DMG addons after a Node 26+ to Node 24 re-exec', () => {
    expect(parseMakeOptions(
      ['--arch=arm64'],
      { SQUIRMY_SKIP_DESKTOP_PREBUILD: '1', SQUIRMY_FORGE_NODE24: '1' },
      'darwin',
    )).toEqual({
      skipPrebuild: true,
      rebuildMacosDmgAddons: true,
      forwarded: ['--arch=arm64'],
    })
  })
})
