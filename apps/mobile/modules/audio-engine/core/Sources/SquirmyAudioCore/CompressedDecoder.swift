import AudioToolbox
import CoreMedia
import Foundation

/// Whole compressed packets with the playable range in the file's own sample frames.
struct CompressedPackets {
  let data: Data
  let descriptions: [AudioStreamPacketDescription]
  let start: Int64
  let end: Int64
  let trimStart: Int64
  let trimEnd: Int64
  let timescale: CMTimeScale

  var duration: CMTime { CMTime(value: end - start, timescale: timescale) }

  /// The renderer decodes the whole packet even when a seek lands inside it.
  func sampleBuffer(format: CMAudioFormatDescription, at time: CMTime, from frame: Int64) throws -> CMSampleBuffer {
    var block: CMBlockBuffer?
    let allocation = CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: data.count,
        blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: data.count,
        flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
    guard allocation == noErr, let block else { throw EngineError.status(allocation, "Couldn’t allocate compressed audio") }
    let copy = data.withUnsafeBytes {
      CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: $0.count)
    }
    guard copy == noErr else { throw EngineError.status(copy, "Couldn’t copy compressed audio") }
    var buffer: CMSampleBuffer?
    let status = CMAudioSampleBufferCreateReadyWithPacketDescriptions(allocator: nil, dataBuffer: block,
        formatDescription: format, sampleCount: descriptions.count, presentationTimeStamp: time,
        packetDescriptions: descriptions, sampleBufferOut: &buffer)
    guard status == noErr, let buffer else { throw EngineError.status(status, "Couldn’t queue compressed audio") }
    let leading = trimStart + frame - start
    if leading > 0 {
      CMSetAttachment(buffer, key: kCMSampleBufferAttachmentKey_TrimDurationAtStart,
                      value: CMTimeCopyAsDictionary(CMTime(value: leading, timescale: timescale), allocator: nil),
                      attachmentMode: kCMAttachmentMode_ShouldPropagate)
      // The timestamp is where the first audible sample belongs on the engine timeline.
      CMSampleBufferSetOutputPresentationTimeStamp(buffer, newValue: time)
    }
    if trimEnd > 0 {
      CMSetAttachment(buffer, key: kCMSampleBufferAttachmentKey_TrimDurationAtEnd,
                      value: CMTimeCopyAsDictionary(CMTime(value: trimEnd, timescale: timescale), allocator: nil),
                      attachmentMode: kCMAttachmentMode_ShouldPropagate)
    }
    return buffer
  }
}

/// Reads Dolby packets over ByteSource without passing them through a PCM decoder.
final class CompressedDecoder {
  let format: CMAudioFormatDescription
  let sampleRate: Double
  let framesPerPacket: Int64
  let lengthFrames: Int64
  private let file: OpenAudioFile
  private let bytesPerPacket: UInt32
  private let maximumPacketSize: Int
  private let priming: Int64
  private(set) var position: Int64 = 0

  /// Core Audio supplies the decoder used by AVSampleBufferAudioRenderer. Capabilities
  /// belong to the system; whether the current route spatializes is decided at playback.
  static let codecs: [(id: AudioFormatID, name: String)] = [
    (kAudioFormatEnhancedAC3, "eac3"), (kAudioFormatAC3, "ac3"),
  ].filter { supports($0.0) }

  private static func supports(_ id: AudioFormatID) -> Bool {
    var id = id
    var size: UInt32 = 0
    return AudioFormatGetPropertyInfo(kAudioFormatProperty_Decoders, UInt32(MemoryLayout<AudioFormatID>.size), &id, &size) == noErr
      && size >= MemoryLayout<AudioClassDescription>.size
  }

  /// Nil for other codecs so the same open file can go to the PCM decoder.
  init?(file: OpenAudioFile) throws {
    var asbd = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    let status = AudioFileGetProperty(file.id, kAudioFilePropertyDataFormat, &size, &asbd)
    try file.check(status, "Couldn’t read the audio format")
    guard Self.codecs.contains(where: { $0.id == asbd.mFormatID }) else { return nil }
    guard asbd.mSampleRate > 0, asbd.mSampleRate <= Double(Int32.max), asbd.mFramesPerPacket > 0 else {
      throw EngineError(message: "This Dolby audio has invalid packet timing")
    }

    let cookie = try Self.property(kAudioFilePropertyMagicCookieData, in: file)
    let layout = try Self.property(kAudioFilePropertyChannelLayout, in: file)
    var format: CMAudioFormatDescription?
    let formatStatus = layout.withUnsafeBytes { layoutBytes in
      cookie.withUnsafeBytes { cookieBytes in
        CMAudioFormatDescriptionCreate(allocator: nil, asbd: &asbd, layoutSize: layoutBytes.count,
            layout: layout.isEmpty ? nil : layoutBytes.baseAddress?.assumingMemoryBound(to: AudioChannelLayout.self),
            magicCookieSize: cookieBytes.count, magicCookie: cookie.isEmpty ? nil : cookieBytes.baseAddress,
            extensions: nil, formatDescriptionOut: &format)
      }
    }
    guard formatStatus == noErr, let format else { throw EngineError.status(formatStatus, "Couldn’t describe the Dolby audio") }

    var packetBytes = asbd.mBytesPerPacket
    if packetBytes == 0 {
      size = UInt32(MemoryLayout<UInt32>.size)
      try file.check(AudioFileGetProperty(file.id, kAudioFilePropertyPacketSizeUpperBound, &size, &packetBytes),
                     "Couldn’t read the Dolby packet size")
    }
    var count: Int64 = 0
    size = UInt32(MemoryLayout<Int64>.size)
    try file.check(AudioFileGetProperty(file.id, kAudioFilePropertyAudioDataPacketCount, &size, &count),
                   "Couldn’t read the Dolby packet count")
    let framesPerPacket = Int64(asbd.mFramesPerPacket)
    guard packetBytes > 0, count >= 0, count <= Int64.max / framesPerPacket else {
      throw EngineError(message: "This Dolby audio has an invalid packet table")
    }
    let totalFrames = count * framesPerPacket
    var table = AudioFilePacketTableInfo()
    size = UInt32(MemoryLayout<AudioFilePacketTableInfo>.size)
    let tableStatus = AudioFileGetProperty(file.id, kAudioFilePropertyPacketTableInfo, &size, &table)
    if let error = file.readError { throw error }
    let priming = Int64(table.mPrimingFrames)
    let remainder = Int64(table.mRemainderFrames)
    if tableStatus == noErr, priming >= 0, remainder >= 0, priming + remainder <= totalFrames,
       table.mNumberValidFrames >= 0, table.mNumberValidFrames <= totalFrames - priming - remainder {
      self.priming = priming
      lengthFrames = table.mNumberValidFrames
    } else {
      self.priming = 0
      lengthFrames = totalFrames
    }
    self.file = file
    self.format = format
    sampleRate = asbd.mSampleRate
    self.framesPerPacket = framesPerPacket
    bytesPerPacket = asbd.mBytesPerPacket
    maximumPacketSize = Int(packetBytes)
  }

  func seek(to frame: Int64) {
    position = min(lengthFrames, max(0, frame))
  }

  func readPackets(maxPackets: Int) throws -> CompressedPackets? {
    guard position < lengthFrames, maxPackets > 0 else { return nil }
    let packet = (position + priming) / framesPerPacket
    let lastPacket = (lengthFrames + priming - 1) / framesPerPacket
    var count = UInt32(min(Int64(maxPackets), lastPacket - packet + 1, Int64(UInt32.max) / Int64(maximumPacketSize)))
    var byteCount = count * UInt32(maximumPacketSize)
    var data = Data(count: Int(byteCount))
    var descriptions = [AudioStreamPacketDescription](repeating: AudioStreamPacketDescription(), count: Int(count))
    let status = data.withUnsafeMutableBytes {
      AudioFileReadPacketData(file.id, false, &byteCount, &descriptions, packet, &count, $0.baseAddress!)
    }
    if let error = file.readError { throw error }
    guard status == noErr || (status == kAudioFileEndOfFileError && count > 0) else {
      throw EngineError.status(status, "Couldn’t read the Dolby audio packets")
    }
    guard count > 0, byteCount > 0 else { throw EngineError(message: "The Dolby audio ended before its packet table") }
    data.count = Int(byteCount)
    descriptions.removeLast(descriptions.count - Int(count))
    // AudioFileReadPacketData fills descriptions only for variable-size packets.
    if bytesPerPacket > 0 {
      for index in descriptions.indices {
        descriptions[index] = AudioStreamPacketDescription(mStartOffset: Int64(index) * Int64(bytesPerPacket),
                                                            mVariableFramesInPacket: 0, mDataByteSize: bytesPerPacket)
      }
    }
    let start = packet * framesPerPacket - priming
    let end = start + Int64(count) * framesPerPacket
    let packets = CompressedPackets(data: data, descriptions: descriptions, start: position, end: min(end, lengthFrames),
                                    trimStart: position - start, trimEnd: max(0, end - lengthFrames), timescale: CMTimeScale(sampleRate))
    position = packets.end
    return packets
  }

  private static func property(_ property: AudioFilePropertyID, in file: OpenAudioFile) throws -> Data {
    var size: UInt32 = 0
    let info = AudioFileGetPropertyInfo(file.id, property, &size, nil)
    if let error = file.readError { throw error }
    guard info == noErr, size > 0 else { return Data() }
    var data = Data(count: Int(size))
    let status = data.withUnsafeMutableBytes { AudioFileGetProperty(file.id, property, &size, $0.baseAddress!) }
    try file.check(status, "Couldn’t read the Dolby audio format")
    data.count = Int(size)
    return data
  }
}
