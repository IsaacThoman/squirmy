import Foundation

/// Mirrors `packages/contracts/src/playback.ts`.

/// Relative descriptor and share URLs resolve against the server root. A local file is absolute.
public func resolveStreamURL(base: URL, _ url: String) -> URL? {
  if let absolute = URL(string: url), absolute.scheme != nil { return absolute }
  var root = base.absoluteString
  if root.hasSuffix("/") { root.removeLast() }
  return URL(string: root + (url.hasPrefix("/") ? "" : "/") + url)
}

/// `original` serves the file untouched; the rest are the server's transcodes.
public enum StreamProfile: String, TolerantEnum {
  case original
  case aac256 = "aac_256"
  case opus192 = "opus_192"
  case opus128 = "opus_128"
  case opus96 = "opus_96"
  case mp3320 = "mp3_320"
  case mp3192 = "mp3_192"
  case flacMp4 = "flac_mp4"
  case opusMp4192 = "opus_mp4_192"
  case opusMp496 = "opus_mp4_96"
  case aacMp4256 = "aac_mp4_256"
  case aacMp4160 = "aac_mp4_160"
  case copyMp4 = "copy_mp4"
  case unknown = "__unknown"
  public static let fallback = StreamProfile.unknown
}

/// Why a client opens a stream, in the server's encoder scheduling order.
public enum StreamIntent: String, Codable, Sendable {
  case play, next, cache, download
}

public enum TranscodeReason: String, TolerantEnum {
  case quality, codec
  case unknown = "__unknown"
  public static let fallback = TranscodeReason.unknown
}

/// Loudness data, dB relative to -18 LUFS; peaks are linear.
public struct Normalization: Codable, Sendable, Hashable {
  public var trackGainDb: Double?
  public var albumGainDb: Double?
  public var trackPeak: Double?
  public var albumPeak: Double?
  public var estimated: Bool?

  public init(trackGainDb: Double? = nil, albumGainDb: Double? = nil, trackPeak: Double? = nil, albumPeak: Double? = nil, estimated: Bool? = nil) {
    self.trackGainDb = trackGainDb
    self.albumGainDb = albumGainDb
    self.trackPeak = trackPeak
    self.albumPeak = albumPeak
    self.estimated = estimated
  }
}

/// The file a stream is made from.
public struct PlaybackSource: Codable, Sendable, Hashable {
  public var codec: String
  public var lossless: Bool
  public var bitrate: Int?
  public var sampleRate: Int?
  public var bitDepth: Int?
  public var channels: Int?
  public var bytes: Int?
  public var versionId: String?

  public init(codec: String, lossless: Bool, bitrate: Int? = nil, sampleRate: Int? = nil, bitDepth: Int? = nil, channels: Int? = nil, bytes: Int? = nil, versionId: String? = nil) {
    self.codec = codec
    self.lossless = lossless
    self.bitrate = bitrate
    self.sampleRate = sampleRate
    self.bitDepth = bitDepth
    self.channels = channels
    self.bytes = bytes
    self.versionId = versionId
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(codec, forKey: .codec)
    try c.encode(lossless, forKey: .lossless)
    try c.encode(bitrate, forKey: .bitrate)
    try c.encode(sampleRate, forKey: .sampleRate)
    try c.encode(bitDepth, forKey: .bitDepth)
    try c.encode(channels, forKey: .channels)
    try c.encode(bytes, forKey: .bytes)
    try c.encode(versionId, forKey: .versionId)
  }
}

public struct Gapless: Codable, Sendable, Hashable {
  public var sampleRate: Int
  public var primingFrames: Int
  public var frames: Int
}

/// `GET /tracks/:id/playback`. `url` is signed and relative to the server origin.
public struct PlaybackDescriptor: Codable, Sendable, Hashable {
  public var trackId: String
  public var albumId: String?
  public var fileId: String
  public var url: String
  public var expiresAt: String {
    didSet { expiresAtMs = ServerDate.milliseconds(expiresAt) ?? 0 }
  }
  public var profile: StreamProfile
  public var transcoded: Bool
  public var mime: String
  public var codec: String
  public var lossless: Bool
  public var bitrate: Int?
  public var sampleRate: Int?
  public var bitDepth: Int?
  public var durationMs: Int
  public var bytes: Int?
  public var normalization: Normalization?
  public var gapless: Gapless?
  public var source: PlaybackSource
  public var transcodeReason: TranscodeReason?

  public init(
    trackId: String, albumId: String? = nil, fileId: String, url: String, expiresAt: String, profile: StreamProfile = .original,
    transcoded: Bool = false, mime: String = "audio/flac", codec: String = "flac", lossless: Bool = true, bitrate: Int? = nil,
    sampleRate: Int? = nil, bitDepth: Int? = nil, durationMs: Int = 0, bytes: Int? = nil, normalization: Normalization? = nil,
    gapless: Gapless? = nil, source: PlaybackSource? = nil, transcodeReason: TranscodeReason? = nil
  ) {
    self.trackId = trackId
    self.albumId = albumId
    self.fileId = fileId
    self.url = url
    self.expiresAt = expiresAt
    self.expiresAtMs = ServerDate.milliseconds(expiresAt) ?? 0
    self.profile = profile
    self.transcoded = transcoded
    self.mime = mime
    self.codec = codec
    self.lossless = lossless
    self.bitrate = bitrate
    self.sampleRate = sampleRate
    self.bitDepth = bitDepth
    self.durationMs = durationMs
    self.bytes = bytes
    self.normalization = normalization
    self.gapless = gapless
    self.source = source ?? PlaybackSource(codec: codec, lossless: lossless, bitrate: bitrate, sampleRate: sampleRate, bitDepth: bitDepth, bytes: bytes)
    self.transcodeReason = transcodeReason
  }

  enum CodingKeys: String, CodingKey {
    case trackId, albumId, fileId, url, expiresAt, profile, transcoded, mime, codec, lossless, bitrate, sampleRate, bitDepth
    case durationMs, bytes, normalization, gapless, source, transcodeReason
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    trackId = try c.decode(String.self, forKey: .trackId)
    albumId = try c.decodeIfPresent(String.self, forKey: .albumId)
    fileId = try c.decode(String.self, forKey: .fileId)
    url = try c.decode(String.self, forKey: .url)
    expiresAt = try c.decode(String.self, forKey: .expiresAt)
    expiresAtMs = ServerDate.milliseconds(expiresAt) ?? 0
    profile = try c.decodeIfPresent(StreamProfile.self, forKey: .profile) ?? .original
    transcoded = try c.decodeIfPresent(Bool.self, forKey: .transcoded) ?? false
    mime = try c.decodeIfPresent(String.self, forKey: .mime) ?? "application/octet-stream"
    codec = try c.decodeIfPresent(String.self, forKey: .codec) ?? ""
    lossless = try c.decodeIfPresent(Bool.self, forKey: .lossless) ?? false
    bitrate = try c.decodeIfPresent(Int.self, forKey: .bitrate)
    sampleRate = try c.decodeIfPresent(Int.self, forKey: .sampleRate)
    bitDepth = try c.decodeIfPresent(Int.self, forKey: .bitDepth)
    durationMs = try c.decodeIfPresent(Int.self, forKey: .durationMs) ?? 0
    bytes = try c.decodeIfPresent(Int.self, forKey: .bytes)
    normalization = try? c.decodeIfPresent(Normalization.self, forKey: .normalization)
    gapless = try? c.decodeIfPresent(Gapless.self, forKey: .gapless)
    source = try c.decodeIfPresent(PlaybackSource.self, forKey: .source)
      ?? PlaybackSource(codec: codec, lossless: lossless, bitrate: bitrate, sampleRate: sampleRate, bitDepth: bitDepth, bytes: bytes)
    transcodeReason = try c.decodeIfPresent(TranscodeReason.self, forKey: .transcodeReason)
  }

  /// Epoch milliseconds the signed URL stops working.
  public private(set) var expiresAtMs: Double

  /// The file extension for saving what the URL delivers, so AVFoundation reads it by type.
  public var fileExtension: String {
    switch mime.lowercased() {
    case "audio/flac", "audio/x-flac": "flac"
    case "audio/mpeg", "audio/mp3": "mp3"
    case "audio/aac", "audio/aacp": "aac"
    case "audio/mp4", "audio/x-m4a", "audio/m4a": "m4a"
    case "audio/ogg", "audio/opus": "ogg"
    case "audio/wav", "audio/x-wav", "audio/wave": "wav"
    case "audio/aiff", "audio/x-aiff": "aiff"
    default:
      switch codec.lowercased() {
      case "flac": "flac"
      case "mp3": "mp3"
      case "aac": "m4a"
      case "alac": "m4a"
      case "wav": "wav"
      case "aiff": "aiff"
      default: "audio"
      }
    }
  }
}

/// Query of `GET /tracks/:id/playback`.
public struct PlaybackQuery: Sendable, Hashable {
  public var albumId: String?
  public var quality: StreamQuality
  public var codecs: [String]
  public var download: Bool
  public var intent: StreamIntent?
  /**
   * Asks for the server's fragmented MP4 transcodes (`containers=fmp4`): AAC in MP4 with exact
   * gapless numbers. Only for downloads: the server sends a transcode it is still making without
   * byte ranges, which AVPlayer refuses for MP4 (-11850) but plays for ADTS and MP3, so streams
   * keep the classic profiles. A file on disk plays either way.
   */
  public var fragmented: Bool

  public init(albumId: String? = nil, quality: StreamQuality = .original, codecs: [String] = PlaybackQuery.watchCodecs, download: Bool = false, intent: StreamIntent? = nil, fragmented: Bool = false) {
    self.albumId = albumId
    self.quality = quality
    self.codecs = codecs
    self.download = download
    self.intent = intent
    self.fragmented = fragmented
  }

  /// A download: `quality`, fragmented MP4 for gapless numbers.
  public static func download(albumId: String?, quality: StreamQuality) -> PlaybackQuery {
    PlaybackQuery(albumId: albumId, quality: quality, download: true, intent: .download, fragmented: true)
  }

  /**
   * What AVPlayer on watchOS decodes from the server's classic profiles. Opus and Vorbis need
   * Ogg, which AVPlayer does not read; with them left out the server sends AAC (ADTS) or MP3.
   */
  public static let watchCodecs = ["flac", "alac", "aac", "mp3", "wav", "aiff"]
}
