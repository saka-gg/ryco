import CoreMedia
import Foundation

/// One H.264 access unit as an encoder sends it (Annex B, with start codes), taken apart into what
/// the system's decoder wants: the parameter sets, and the rest with lengths in front.
struct H264AccessUnit {
  /// The last sequence and picture parameter set in it.
  private(set) var sequenceParameters: Data?
  private(set) var pictureParameters: Data?
  /// Each remaining NAL unit behind its length in four bytes.
  private(set) var samples = Data()

  init(annexB: Data) {
    samples.reserveCapacity(annexB.count + 16)
    annexB.withUnsafeBytes { bytes in
      var start = Self.nextStartCode(in: bytes, from: 0)?.end
      while let unitStart = start {
        let next = Self.nextStartCode(in: bytes, from: unitStart)
        var end = next?.start ?? bytes.count
        // Zeros between two units belong to neither.
        while end > unitStart, bytes[end - 1] == 0 { end -= 1 }
        if end > unitStart { add(bytes[unitStart..<end]) }
        start = next?.end
      }
    }
  }

  private mutating func add(_ unit: Slice<UnsafeRawBufferPointer>) {
    switch unit[unit.startIndex] & 0x1f {
    case 7: sequenceParameters = Data(unit)
    case 8: pictureParameters = Data(unit)
    case 9: break  // The delimiter between access units says nothing here.
    default:
      withUnsafeBytes(of: UInt32(unit.count).bigEndian) { samples.append(contentsOf: $0) }
      samples.append(contentsOf: unit)
    }
  }

  /// Three bytes, 00 00 01; a fourth in front is a zero like any other.
  private static func nextStartCode(
    in bytes: UnsafeRawBufferPointer, from: Int
  ) -> (start: Int, end: Int)? {
    var index = from + 2
    while index < bytes.count {
      // Whatever is above one can be no part of a start code that ends here or at the next two.
      if bytes[index] > 1 {
        index += 3
      } else if bytes[index] == 1, bytes[index - 1] == 0, bytes[index - 2] == 0 {
        return (index - 2, index + 1)
      } else {
        index += 1
      }
    }
    return nil
  }
}

extension CMVideoFormatDescription {
  /// Nil for parameter sets the system cannot read.
  static func h264(sequenceParameters: Data, pictureParameters: Data) -> CMVideoFormatDescription? {
    try? CMVideoFormatDescription(
      h264ParameterSets: [sequenceParameters, pictureParameters], nalUnitHeaderLength: 4)
  }
}

extension CMSampleBuffer {
  /// A sample that shows as soon as it is decoded: a live screen has no schedule.
  static func immediate(_ samples: Data, format: CMVideoFormatDescription) -> CMSampleBuffer? {
    do {
      let block = try CMBlockBuffer(length: samples.count)
      try samples.withUnsafeBytes { try block.replaceDataBytes(with: $0) }
      let buffer = try CMSampleBuffer(
        dataBuffer: block, formatDescription: format, numSamples: 1, sampleTimings: [],
        sampleSizes: [samples.count])
      buffer.sampleAttachments[0][.displayImmediately] = true
      return buffer
    } catch {
      return nil
    }
  }
}
