import Foundation

/// Loudness normalization and the signal report, ported from client-core's `normalization.ts` and `signal.ts`.

/// The loudness `Normalization`'s gains bring a song to, in LUFS.
public let referenceLufs: Double = -18

public struct GainContext: Sendable, Hashable {
  /// Played as part of its album, in album order: decides album versus track gain in `auto`.
  public var albumContext: Bool
  /// The output can amplify above unity.
  public var canBoost: Bool
  public var limiter: Bool
  public var targetLufs: Double

  public init(albumContext: Bool, canBoost: Bool = false, limiter: Bool = false, targetLufs: Double = referenceLufs) {
    self.albumContext = albumContext
    self.canBoost = canBoost
    self.limiter = limiter
    self.targetLufs = targetLufs
  }
}

public struct AppliedGain: Sendable, Hashable {
  public var gain: Double
  /// Which gain it comes from; nil when it is 1 for want of one.
  public var applied: String?
}

/**
 * Linear gain for loudness normalization: `off` or no data is 1; the chosen gain falls back
 * to the other when missing; moved by the target's distance from -18; held under `1/peak`
 * without a limiter, and under 1 when the output cannot boost.
 */
public func appliedGain(_ mode: NormalizationMode, _ normalization: Normalization?, _ context: GainContext) -> AppliedGain {
  guard mode != .off, let normalization else { return AppliedGain(gain: 1, applied: nil) }
  let album = mode == .album || (mode == .auto && context.albumContext)
  let track = (gainDb: normalization.trackGainDb, peak: normalization.trackPeak, source: "track")
  let whole = (gainDb: normalization.albumGainDb, peak: normalization.albumPeak, source: "album")
  let (preferred, fallback) = album ? (whole, track) : (track, whole)
  let chosen = preferred.gainDb != nil ? preferred : fallback
  guard let gainDb = chosen.gainDb, gainDb.isFinite, context.targetLufs.isFinite else { return AppliedGain(gain: 1, applied: nil) }
  var gain = pow(10, (gainDb + context.targetLufs - referenceLufs) / 20)
  if !context.limiter {
    if let peak = chosen.peak, peak.isFinite, peak > 0 { gain = min(gain, 1 / peak) }
    else if chosen.source == "track" && normalization.estimated == true { gain = min(gain, 1) }
  }
  if !context.canBoost { gain = min(gain, 1) }
  guard gain.isFinite, gain >= 0 else { return AppliedGain(gain: 1, applied: nil) }
  return AppliedGain(gain: gain, applied: chosen.source)
}

/// What a device that plays `descriptor` for `entryId` reports (see "Signal path").
public func signalReport(entryId: String, descriptor: PlaybackDescriptor, mode: NormalizationMode, targetLufs: Double, gain: AppliedGain, local: Bool) -> SignalReport {
  let applied = mode == .off ? nil : gain.applied
  let tenths = { (value: Double) in (value * 10).rounded() / 10 }
  return SignalReport(
    entryId: entryId,
    trackId: descriptor.trackId,
    source: descriptor.source,
    delivery: .init(
      profile: descriptor.profile, transcoded: descriptor.transcoded, codec: descriptor.codec, lossless: descriptor.lossless,
      bitrate: descriptor.bitrate, sampleRate: descriptor.sampleRate, bitDepth: descriptor.bitDepth,
      channels: descriptor.transcoded ? (descriptor.source.channels == 1 ? 1 : 2) : descriptor.source.channels,
      reason: descriptor.transcoded ? descriptor.transcodeReason : nil, local: local
    ),
    normalization: .init(
      mode: mode,
      applied: applied,
      gainDb: applied != nil && gain.gain.isFinite && gain.gain > 0 ? tenths(20 * log10(gain.gain)) : nil,
      targetLufs: applied != nil && targetLufs.isFinite ? targetLufs : nil
    ),
    deviceId: nil
  )
}

/// Now Playing's format pill: "FLAC", "AAC 256kbps". Nil when the codec is unknown.
public func audioFormatLabel(codec: String, lossless: Bool, bitrate: Int?) -> String? {
  let name = codec.trimmingCharacters(in: .whitespaces).lowercased()
  guard !name.isEmpty else { return nil }
  let label = ["alac": "ALAC", "vorbis": "Vorbis"][name] ?? codecLabel(name)
  if lossless { return label }
  guard let bitrate, bitrate > 0 else { return label }
  return "\(label) \(bitrateStep(bitrate))kbps"
}

public func audioFormatLabel(_ signal: SignalReport?) -> String? {
  guard let delivery = signal?.delivery else { return nil }
  return audioFormatLabel(codec: delivery.codec, lossless: delivery.lossless, bitrate: delivery.bitrate)
}

private let bitrateSteps = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]

/// Bits per second as the nearest encoder step in kbps.
public func bitrateStep(_ bitsPerSecond: Int) -> Int {
  let kbps = Double(bitsPerSecond) / 1000
  if kbps < Double(bitrateSteps[0]) * 0.9 || kbps > Double(bitrateSteps.last!) * 1.1 { return Int(kbps.rounded()) }
  return bitrateSteps.min { abs(Double($0) - kbps) < abs(Double($1) - kbps) }!
}

/// `flac` → `FLAC`, `alac` → `Apple Lossless`; anything else in capitals.
public func codecLabel(_ codec: String) -> String {
  ["flac": "FLAC", "alac": "Apple Lossless", "aac": "AAC", "mp3": "MP3", "opus": "Opus", "vorbis": "Ogg Vorbis", "wav": "WAV", "aiff": "AIFF"][codec.lowercased()] ?? codec.uppercased()
}
