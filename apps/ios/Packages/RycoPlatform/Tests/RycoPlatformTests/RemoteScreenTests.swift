import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import RycoPlatform

@MainActor @Suite struct RemoteScreenTests {
  @Test func anAccessUnitIsTakenApart() {
    let unit = H264AccessUnit(
      annexB: Data([
        0, 0, 0, 1, 0x09, 0x10,
        0, 0, 0, 1, 0x67, 1, 0, 0, 3, 1,
        0, 0, 1, 0x68, 2,
        0, 0, 1, 0x65, 0, 0, 3, 1, 0, 0,
        0, 0, 1, 0x65, 9,
      ]))
    #expect(unit.sequenceParameters == Data([0x67, 1, 0, 0, 3, 1]))
    #expect(unit.pictureParameters == Data([0x68, 2]))
    #expect(unit.samples == Data([0, 0, 0, 5, 0x65, 0, 0, 3, 1, 0, 0, 0, 2, 0x65, 9]))
    for nothing in [Data(), Data([0, 0, 1]), Data([1, 2, 3])] {
      #expect(H264AccessUnit(annexB: nothing).samples.isEmpty)
    }
  }

  @Test func aStreamSaysItsSizeOnceAndStartsOver() async throws {
    let clip = try Clip()
    let picture = RemotePicture()
    let events = Events(of: picture)
    // Nothing to show before a stream begins with a keyframe.
    picture.decode(clip.deltas[0], isKeyframe: false)
    for _ in 1...2 {
      picture.configure(clip.key)
      picture.decode(clip.deltas[0], isKeyframe: false)
      picture.decode(clip.key, isKeyframe: true)
      for delta in clip.deltas { picture.decode(delta, isKeyframe: false) }
      #expect(await events.next() == .drew(width: 604, height: 1312))
    }
    picture.clear()
    picture.show(image: try jpeg(width: 30, height: 40))
    #expect(await events.next() == .drew(width: 30, height: 40))
    #expect(picture.imageLayer.contents != nil)
    picture.show(image: try jpeg(width: 60, height: 40))
    #expect(await events.next() == .drew(width: 60, height: 40))
  }

  @Test func aStreamWithoutParametersFailsOnce() async throws {
    let clip = try Clip()
    let picture = RemotePicture()
    let events = Events(of: picture)
    picture.configure(Data([0, 0, 1, 0x67, 0, 0, 1, 0x68]))
    let bare = Data([0, 0, 1, 0x65, 1, 2, 3])
    picture.decode(bare, isKeyframe: true)
    picture.decode(bare, isKeyframe: true)
    #expect(await events.next() == .failed)
    picture.configure(clip.key)
    picture.decode(clip.key, isKeyframe: true)
    #expect(await events.next() == .drew(width: 604, height: 1312))
  }

  private func jpeg(width: Int, height: Int) throws -> Data {
    let context = try #require(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let image = try #require(context.makeImage())
    let data = NSMutableData()
    let target = try #require(
      CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(target, image, nil)
    #expect(CGImageDestinationFinalize(target))
    return data as Data
  }
}

/// Two seconds of a small app, one keyframe in front. The UI tests stream the same file.
private struct Clip {
  let key: Data
  let deltas: [Data]

  init() throws {
    let url = try #require(
      Bundle.module.url(forResource: "device", withExtension: "h264", subdirectory: "Fixtures"))
    let clip = try Data(contentsOf: url)
    let delimiter = Data([0, 0, 0, 1, 0x09])
    var units: [Data] = []
    var start = clip.startIndex
    while start < clip.endIndex {
      let next =
        clip.range(of: delimiter, in: (start + 1)..<clip.endIndex)?.lowerBound ?? clip.endIndex
      units.append(Data(clip[start..<next]))
      start = next
    }
    key = units[0]
    deltas = Array(units.dropFirst())
  }
}

@MainActor private struct Events {
  private let events: AsyncStream<RemotePicture.Event>

  init(of picture: RemotePicture) {
    let (events, continuation) = AsyncStream<RemotePicture.Event>.makeStream()
    self.events = events
    picture.onEvent = { continuation.yield($0) }
  }

  func next() async -> RemotePicture.Event? {
    for await event in events { return event }
    return nil
  }
}
