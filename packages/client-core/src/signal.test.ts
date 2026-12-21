import type { PlaybackDescriptor } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { audioFormat, audioQualityOf, bitrateStep, codecLabel, formatBitrate, formatGain, formatLoudness, fileSection, formatSampleRate, signalReport, signalSections, streamFormat } from './signal.js'

const id = '00000000-0000-4000-8000-000000000001'

function descriptor(overrides: Partial<PlaybackDescriptor> = {}): PlaybackDescriptor {
  return {
    trackId: id, albumId: null, fileId: id, url: '/api/v1/stream/x', expiresAt: new Date(0).toISOString(),
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true,
    bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, durationMs: 1000, bytes: 1_000_000, normalization: null,
    source: { codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, channels: 2, bytes: 1_000_000, versionId: null },
    transcodeReason: null,
    timing: null,
    ...overrides,
  }
}

const off = { mode: 'off' as const, applied: null, gain: 1 }

describe('audioQualityOf', () => {
  it('draws the hi-res line above 48 kHz or 16 bits', () => {
    expect(audioQualityOf({ lossless: true, sampleRate: 44_100, bitDepth: 16 })).toBe('lossless')
    expect(audioQualityOf({ lossless: true, sampleRate: 48_000, bitDepth: 16 })).toBe('lossless')
    expect(audioQualityOf({ lossless: true, sampleRate: 96_000, bitDepth: 24 })).toBe('hi_res_lossless')
    expect(audioQualityOf({ lossless: true, sampleRate: 44_100, bitDepth: 24 })).toBe('hi_res_lossless')
    expect(audioQualityOf({ lossless: true, sampleRate: null, bitDepth: null })).toBe('lossless')
  })

  it('gives lossy streams no tier', () => {
    expect(audioQualityOf({ lossless: false, sampleRate: 96_000, bitDepth: null })).toBeNull()
    expect(audioQualityOf(null)).toBeNull()
  })
})

describe('audioFormat', () => {
  it('names a lossless codec alone, with no resolution', () => {
    expect(audioFormat({ codec: 'flac', lossless: true, bitrate: 4_608_000 })).toEqual({ label: 'FLAC', accessibilityLabel: 'FLAC, lossless' })
    expect(audioFormat({ codec: 'alac', lossless: true, bitrate: null })).toEqual({ label: 'ALAC', accessibilityLabel: 'Apple Lossless' })
    expect(audioFormat({ codec: 'wav', lossless: true, bitrate: 1_411_200 })?.label).toBe('WAV')
  })

  it('gives a lossy codec its bitrate, in the familiar step', () => {
    expect(audioFormat({ codec: 'aac', lossless: false, bitrate: 320_000 })).toEqual({ label: 'AAC 320kbps', accessibilityLabel: 'AAC, 320 kilobits per second' })
    expect(audioFormat({ codec: 'mp3', lossless: false, bitrate: 128_000 })?.label).toBe('MP3 128kbps')
    expect(audioFormat({ codec: 'opus', lossless: false, bitrate: 160_000 })?.label).toBe('Opus 160kbps')
    expect(audioFormat({ codec: 'vorbis', lossless: false, bitrate: 192_000 })?.label).toBe('Vorbis 192kbps')
    expect(audioFormat({ codec: 'mp3', lossless: false, bitrate: 251_340 })?.label).toBe('MP3 256kbps')
  })

  it('names the codec alone without a bitrate, and nothing without a codec', () => {
    expect(audioFormat({ codec: 'mp3', lossless: false, bitrate: null })).toEqual({ label: 'MP3', accessibilityLabel: 'MP3' })
    expect(audioFormat({ codec: '', lossless: false, bitrate: 128_000 })).toBeNull()
    expect(audioFormat(null)).toBeNull()
  })
})

describe('bitrateStep', () => {
  it('rounds to the steps encoders offer, and keeps a rate well past them', () => {
    expect(bitrateStep(317_000)).toBe(320)
    expect(bitrateStep(165_000)).toBe(160)
    expect(bitrateStep(96_400)).toBe(96)
    expect(bitrateStep(500_000)).toBe(500)
    expect(bitrateStep(24_000)).toBe(24)
  })
})

describe('signalReport', () => {
  it('shares timing for the copy in use, when available', () => {
    const timing = { bpm: 132, beatOffsetMs: 340, introEndMs: 4010, outroStartMs: 200000, audibleStartMs: 10, audibleEndMs: null }
    expect(signalReport('e1', descriptor({ timing }), off, true).timing).toEqual(timing)
    expect(signalReport('e1', descriptor(), off, true)).not.toHaveProperty('timing')
  })

  it('names the format delivered, not the file', () => {
    const transcoded = descriptor({ profile: 'aac_256', transcoded: true, codec: 'aac', lossless: false, bitrate: 256_000, sampleRate: 48_000, bitDepth: null, transcodeReason: 'quality' })
    const report = signalReport('e1', transcoded, off, false)
    expect(streamFormat(report)?.label).toBe('AAC 256kbps')
    expect(report.source.bitDepth).toBe(24)
    expect(report.delivery).toMatchObject({ profile: 'aac_256', reason: 'quality', local: false })
    expect(streamFormat(signalReport('e1', descriptor(), off, false))?.label).toBe('FLAC')
    expect(streamFormat(null)).toBeNull()
  })

  it('states the gain applied in dB, rounded', () => {
    const report = signalReport('e1', descriptor(), { mode: 'auto', applied: 'album', gain: 10 ** (-3.24 / 20) }, false)
    expect(report.normalization).toEqual({ mode: 'auto', applied: 'album', gainDb: -3.2 })
  })

  it('states the target, and what the limiter does when there is one', () => {
    const boosted = { mode: 'track' as const, applied: 'track' as const, gain: 10 ** (5.04 / 20), targetLufs: -14, limitDb: 2.26 }
    expect(signalReport('e1', descriptor(), boosted, false).normalization).toEqual({ mode: 'track', applied: 'track', gainDb: 5, targetLufs: -14, limitDb: 2.3 })
    expect(signalReport('e1', descriptor(), { ...boosted, limitDb: null }, false).normalization.limitDb).toBeNull()
    // Nothing of either while nothing is applied.
    expect(signalReport('e1', descriptor(), { ...off, targetLufs: -14, limitDb: 0 }, false).normalization).toEqual({ mode: 'off', applied: null, gainDb: null })
  })
})

describe('signalSections', () => {
  it('words the file, the stream and normalization', () => {
    const transcoded = descriptor({ profile: 'opus_128', transcoded: true, codec: 'opus', lossless: false, bitrate: 128_000, sampleRate: 48_000, bitDepth: null, transcodeReason: 'quality' })
    const sections = signalSections(signalReport('e1', transcoded, { mode: 'track', applied: 'track', gain: 10 ** (-6 / 20) }, true))
    expect(sections.map(section => section.title)).toEqual(['File', 'Playback', 'Volume normalization'])
    expect(sections[0]!.rows).toEqual([
      { label: 'Format', value: 'FLAC · Hi-Res Lossless' },
      { label: 'Sample rate', value: '96 kHz' },
      { label: 'Bit depth', value: '24-bit' },
      { label: 'Bitrate', value: '4,608 kbps' },
      { label: 'Channels', value: 'Stereo' },
      { label: 'File size', value: '977 KB' },
    ])
    expect(sections[1]!.rows).toEqual([
      { label: 'Stream', value: 'Transcoded to Opus 128 kbps' },
      { label: 'Why', value: 'Your streaming quality setting' },
      { label: 'Sample rate', value: '48 kHz' },
      { label: 'From', value: 'A copy on the device' },
    ])
    expect(sections[2]!.rows).toEqual([
      { label: 'Setting', value: 'Per song' },
      { label: 'Applied', value: 'Song level, −6.0 dB' },
      { label: 'Target', value: '−18 LUFS' },
    ])
  })

  it('words the target and the limiter', () => {
    const rows = (normalization: Parameters<typeof signalReport>[2]) => signalSections(signalReport('e1', descriptor(), normalization, false))[2]!.rows
    const boosted = { mode: 'track' as const, applied: 'track' as const, gain: 10 ** (5 / 20), targetLufs: -14 }
    expect(rows({ ...boosted, limitDb: 2.26 })).toEqual([
      { label: 'Setting', value: 'Per song' },
      { label: 'Applied', value: 'Song level, +5.0 dB' },
      { label: 'Target', value: '−14 LUFS' },
      { label: 'Peak limiter', value: 'Turns the loudest peaks down by up to 2.3 dB' },
    ])
    expect(rows({ ...boosted, limitDb: 0 }).at(-1)).toEqual({ label: 'Peak limiter', value: 'Not needed for this song' })
    expect(rows({ ...boosted, limitDb: null }).at(-1)).toEqual({ label: 'Peak limiter', value: 'On' })
    // A device without a limiter, or from before targets: no limiter row, and -18.
    expect(rows({ ...boosted, targetLufs: undefined }).map(row => row.value)).toEqual(['Per song', 'Song level, +5.0 dB', '−18 LUFS'])
  })

  it('leaves out what normalization does not do', () => {
    const [, , normalization] = signalSections(signalReport('e1', descriptor(), off, false))
    expect(normalization!.rows).toEqual([{ label: 'Setting', value: 'Off' }])
  })
})

describe('fileSection', () => {
  it('describes a file before it plays as a playback report would', () => {
    const { source } = descriptor()
    expect(fileSection(source)).toEqual(signalSections(signalReport('e1', descriptor(), off, false))[0])
    expect(fileSection(source).rows.map(row => row.label)).toEqual(['Format', 'Sample rate', 'Bit depth', 'Bitrate', 'Channels', 'File size'])
  })
})

describe('formatting', () => {
  it('formats rates, bitrates, gains and codecs', () => {
    expect(formatSampleRate(44_100)).toBe('44.1 kHz')
    expect(formatSampleRate(192_000)).toBe('192 kHz')
    expect(formatBitrate(1_411_200)).toBe('1,411 kbps')
    expect(formatGain(1)).toBe('+1.0 dB')
    expect(formatGain(0)).toBe('0.0 dB')
    expect(formatLoudness(-14)).toBe('−14 LUFS')
    expect(codecLabel('alac')).toBe('Apple Lossless')
    expect(codecLabel('eac3')).toBe('E-AC-3')
    expect(codecLabel('wv')).toBe('WV')
  })

  it('formats multichannel E-AC-3 as Dolby Atmos', () => {
    expect(audioFormat({ codec: 'eac3', lossless: false, bitrate: 768_000, channels: 6 })).toEqual({
      label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos',
    })
    expect(audioFormat({ codec: 'eac3', lossless: false, bitrate: 256_000, channels: 2 })).toEqual({
      label: 'E-AC-3 256kbps', accessibilityLabel: 'E-AC-3, 256 kilobits per second',
    })
    const atmos = signalReport('e1', descriptor({
      codec: 'eac3', lossless: false, bitrate: 768_000, sampleRate: 48_000, bitDepth: 16,
      source: { ...descriptor().source, codec: 'eac3', lossless: false, bitrate: 768_000, sampleRate: 48_000, bitDepth: 16, channels: 6 },
    }), off, false)
    expect(streamFormat(atmos)).toEqual({ label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos' })
    expect(streamFormat({ ...atmos, delivery: { ...atmos.delivery, channels: undefined } })).toEqual({ label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos' })
  })
})
