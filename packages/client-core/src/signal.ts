import type { AudioTier, NormalizationMode, PlaybackDescriptor, SignalReport, StreamProfile, TranscodeReason } from '@squirmy/contracts'
import { formatBytes } from './format.js'
import { REFERENCE_LUFS, type AppliedGain } from './normalization.js'

/**
 * The quality tier of a lossless stream or file: `hi_res_lossless` above 48 kHz or 16 bits, as
 * streaming services draw the line; `lossless` any other. Track info and the versions say it.
 */
export type AudioQuality = 'hi_res_lossless' | 'lossless'

type Facts = { lossless: boolean; sampleRate: number | null; bitDepth: number | null }

/** The tier of a stream or a file with these facts; null for lossy or unknown. */
export function audioQualityOf(facts: Facts | null | undefined): AudioQuality | null {
  if (!facts?.lossless) return null
  return (facts.sampleRate ?? 0) > 48_000 || (facts.bitDepth ?? 0) > 16 ? 'hi_res_lossless' : 'lossless'
}

export function audioQualityLabel(quality: AudioQuality): string {
  return quality === 'hi_res_lossless' ? 'Hi-Res Lossless' : 'Lossless'
}

/**
 * The format in Now Playing's pill and on an album's header: `label` is what it says ("FLAC",
 * "AAC 320kbps"), `accessibilityLabel` what a screen reader says for it.
 */
export type AudioFormat = { label: string; accessibilityLabel: string }

type FormatFacts = { codec: string; lossless: boolean; bitrate: number | null; channels?: number | null; tier?: AudioTier | null }

const eac3Codecs = new Set(['eac3', 'e-ac-3', 'ec-3', 'ec3'])

/** True for multichannel Dolby Digital Plus (E-AC-3), the format of Dolby Atmos files. */
export function isDolbyAtmos(facts: { codec?: string | null; channels?: number | null; tier?: AudioTier | null } | null | undefined): boolean {
  if (!facts) return false
  if (facts.tier === 'dolby_atmos') return true
  const codec = facts.codec?.trim().toLowerCase()
  return Boolean(codec && eac3Codecs.has(codec) && (facts.channels ?? 0) > 2)
}

// Shorter than `codecLabel`'s names: the pill is small.
const pillCodecs: Record<string, string> = { alac: 'ALAC', vorbis: 'Vorbis' }

/** The bitrates encoders offer, in kbps: a measured 317 or a VBR mean of 251 reads as the setting it came from. */
const bitrateSteps = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]

/** Bits per second as the nearest familiar step in kbps; a rate well past the steps as it is. */
export function bitrateStep(bitsPerSecond: number): number {
  const kbps = bitsPerSecond / 1000
  if (kbps < bitrateSteps[0]! * 0.9 || kbps > bitrateSteps.at(-1)! * 1.1) return Math.round(kbps)
  return bitrateSteps.reduce((best, step) => Math.abs(step - kbps) < Math.abs(best - kbps) ? step : best)
}

/**
 * The pill for a stream or files with these facts: a lossless codec alone ("FLAC", "ALAC"; the
 * sample rate and bit depth are Track info's), a lossy one with its bitrate ("AAC 320kbps"), or
 * the codec alone when the bitrate is unknown. Null when the codec is unknown.
 */
export function audioFormat(facts: FormatFacts | null | undefined): AudioFormat | null {
  const codec = facts?.codec.trim().toLowerCase()
  if (!facts || !codec) return null
  if (isDolbyAtmos(facts)) return { label: 'Dolby Atmos', accessibilityLabel: 'Dolby Atmos' }
  const name = pillCodecs[codec] ?? codecLabel(codec)
  if (facts.lossless) {
    const spoken = codecLabel(codec)
    return { label: name, accessibilityLabel: /lossless/i.test(spoken) ? spoken : `${spoken}, lossless` }
  }
  if (!facts.bitrate) return { label: name, accessibilityLabel: codecLabel(codec) }
  const kbps = bitrateStep(facts.bitrate)
  return { label: `${name} ${kbps}kbps`, accessibilityLabel: `${codecLabel(codec)}, ${kbps} kilobits per second` }
}

/**
 * The pill for what is playing: what reaches the device, after any transcode, so a FLAC file
 * played as AAC says "AAC 256kbps".
 */
export function streamFormat(signal: (Pick<SignalReport, 'delivery'> & Partial<Pick<SignalReport, 'source'>>) | null | undefined): AudioFormat | null {
  if (!signal) return null
  const channels = signal.delivery.channels ?? (!signal.delivery.transcoded ? signal.source?.channels : undefined)
  return audioFormat({ ...signal.delivery, channels })
}

/**
 * What a device that plays `descriptor` for `entryId` reports (see "Signal path" in the
 * session contract). `normalization` is what the device applies to it (`appliedGain`'s
 * answer, with the device's mode and target); `local` that it plays a copy on the device.
 */
export function signalReport(
  entryId: string,
  descriptor: PlaybackDescriptor,
  normalization: AppliedGain & { mode: NormalizationMode; targetLufs?: number },
  local: boolean,
): SignalReport {
  const applied = normalization.mode === 'off' ? null : normalization.applied
  return {
    entryId,
    trackId: descriptor.trackId,
    fileId: descriptor.fileId,
    ...descriptor.timing ? { timing: descriptor.timing } : {},
    source: descriptor.source,
    delivery: {
      profile: descriptor.profile,
      transcoded: descriptor.transcoded,
      codec: descriptor.codec,
      lossless: descriptor.lossless,
      bitrate: descriptor.bitrate,
      sampleRate: descriptor.sampleRate,
      bitDepth: descriptor.bitDepth,
      channels: descriptor.transcoded ? (descriptor.source.channels === 1 ? 1 : 2) : descriptor.source.channels,
      reason: descriptor.transcoded ? descriptor.transcodeReason : null,
      local,
    },
    normalization: {
      mode: normalization.mode,
      applied,
      // Rounded so a report is sent again only when the change can be heard.
      gainDb: applied ? tenths(20 * Math.log10(normalization.gain)) : null,
      ...applied && normalization.targetLufs !== undefined ? { targetLufs: normalization.targetLufs } : {},
      ...applied && normalization.limitDb !== undefined ? { limitDb: normalization.limitDb === null ? null : tenths(normalization.limitDb) } : {},
    },
  }
}

const tenths = (value: number) => Math.round(value * 10) / 10

const codecNames: Record<string, string> = {
  flac: 'FLAC', alac: 'Apple Lossless', aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Ogg Vorbis', wav: 'WAV', aiff: 'AIFF', eac3: 'E-AC-3', ac3: 'AC-3',
}

/** `flac` → `FLAC`, `alac` → `Apple Lossless`; anything else in capitals. */
export function codecLabel(codec: string): string {
  return codecNames[codec.toLowerCase()] ?? codec.toUpperCase()
}

/** `44100` → `44.1 kHz`, `96000` → `96 kHz`. */
export function formatSampleRate(hz: number): string {
  const khz = hz / 1000
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`
}

/** Bits per second as `256 kbps`, `1,411 kbps`. */
export function formatBitrate(bitsPerSecond: number): string {
  return `${Math.round(bitsPerSecond / 1000).toLocaleString('en-US')} kbps`
}

export function channelsLabel(channels: number): string {
  return channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : `${channels} channels`
}

const profileNames: Record<Exclude<StreamProfile, 'original'>, string> = {
  aac_256: 'AAC 256 kbps', opus_192: 'Opus 192 kbps', opus_128: 'Opus 128 kbps', opus_96: 'Opus 96 kbps',
  mp3_320: 'MP3 320 kbps', mp3_192: 'MP3 192 kbps',
  flac_mp4: 'FLAC', opus_mp4_192: 'Opus 192 kbps', opus_mp4_96: 'Opus 96 kbps',
  aac_mp4_256: 'AAC 256 kbps', aac_mp4_160: 'AAC 160 kbps', copy_mp4: 'Fragmented MP4',
}

const reasonNames: Record<TranscodeReason, string> = {
  quality: 'Your streaming quality setting',
  codec: 'The device can’t play the original format',
}

const modeNames: Record<NormalizationMode, string> = { off: 'Off', track: 'Per song', album: 'Per album', auto: 'Automatic' }

/** `-14` → `−14 LUFS`. */
export function formatLoudness(lufs: number): string {
  return `${lufs < 0 ? '−' : ''}${Math.abs(lufs)} LUFS`
}

/** `-3.24` → `−3.2 dB`, `1` → `+1.0 dB`. */
export function formatGain(db: number): string {
  const rounded = Math.round(db * 10) / 10
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : ''
  return `${sign}${Math.abs(rounded).toFixed(1)} dB`
}

export type TrackInfoRow = { label: string; value: string }
export type TrackInfoSection = { title: string; rows: TrackInfoRow[] }

/**
 * Track info's File section: what the file a song plays from is, from its playback report or,
 * before it plays, from `GET /tracks/:id/playback`'s `source`.
 */
export function fileSection(source: NonNullable<SignalReport['source']>): TrackInfoSection {
  const quality = audioQualityOf(source)
  const formatValue = isDolbyAtmos(source)
    ? `Dolby Atmos · ${codecLabel(source.codec)}`
    : quality ? `${codecLabel(source.codec)} · ${audioQualityLabel(quality)}` : codecLabel(source.codec)
  return {
    title: 'File',
    rows: compact([
      { label: 'Format', value: formatValue },
      source.sampleRate ? { label: 'Sample rate', value: formatSampleRate(source.sampleRate) } : null,
      source.bitDepth ? { label: 'Bit depth', value: `${source.bitDepth}-bit` } : null,
      source.bitrate ? { label: 'Bitrate', value: formatBitrate(source.bitrate) } : null,
      source.channels ? { label: 'Channels', value: channelsLabel(source.channels) } : null,
      source.bytes ? { label: 'File size', value: formatBytes(source.bytes) } : null,
    ]),
  }
}

/**
 * The audio sections of a Track Info sheet, worded alike on every client: the file, how it
 * reaches the device, and loudness normalization. Rows the report does not know are left out.
 */
export function signalSections(signal: SignalReport): TrackInfoSection[] {
  const { source, delivery, normalization } = signal
  const sections: TrackInfoSection[] = []
  if (source) sections.push(fileSection(source))
  const stream = delivery.profile === 'copy_mp4' ? `${codecLabel(delivery.codec)} in fragmented MP4` : delivery.transcoded
    ? `Transcoded to ${delivery.profile === 'original' ? codecLabel(delivery.codec) : profileNames[delivery.profile]}`
    : 'Original file'
  sections.push({
    title: 'Playback',
    rows: compact([
      { label: 'Stream', value: stream },
      delivery.reason ? { label: 'Why', value: reasonNames[delivery.reason] } : null,
      delivery.transcoded && delivery.sampleRate ? { label: 'Sample rate', value: formatSampleRate(delivery.sampleRate) } : null,
      { label: 'From', value: delivery.local ? 'A copy on the device' : 'Streamed from the server' },
    ]),
  })
  const applied = normalization.applied
  sections.push({
    title: 'Volume normalization',
    rows: compact([
      { label: 'Setting', value: modeNames[normalization.mode] },
      normalization.mode === 'off' ? null : {
        label: 'Applied',
        value: applied && normalization.gainDb !== null
          ? `${applied === 'album' ? 'Album' : 'Song'} level, ${formatGain(normalization.gainDb)}`
          : 'None: no loudness data for this song',
      },
      applied ? { label: 'Target', value: formatLoudness(normalization.targetLufs ?? REFERENCE_LUFS) } : null,
      applied && normalization.limitDb !== undefined ? { label: 'Peak limiter', value: limiterValue(normalization.limitDb) } : null,
    ]),
  })
  return sections
}

/** What the limiter does to the song: nothing, how much at most, or unknown without its peak. */
function limiterValue(limitDb: number | null): string {
  if (limitDb === null) return 'On'
  return limitDb > 0 ? `Turns the loudest peaks down by up to ${limitDb.toFixed(1)} dB` : 'Not needed for this song'
}

function compact<T>(items: (T | null)[]): T[] {
  return items.filter((item): item is T => item !== null)
}
