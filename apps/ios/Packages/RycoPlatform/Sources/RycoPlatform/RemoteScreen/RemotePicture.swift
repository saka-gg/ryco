@preconcurrency import AVFoundation
import ImageIO
import Synchronization

/// Draws a remote screen: an H.264 stream or single images, whichever arrives. Pictures live in the
/// two layers only, never in a file or a log.
@MainActor public final class RemotePicture {
  public enum Event: Equatable, Sendable {
    /// The first picture of a stream, or one of another size than the last.
    case drew(width: Int, height: Int)
    /// The decoder cannot go on without a new stream.
    case failed
  }

  public let videoLayer = AVSampleBufferDisplayLayer()
  public let imageLayer = CALayer()
  public var onEvent: ((Event) -> Void)?

  private let decoder: Decoder
  private var decodeFailures: (any NSObjectProtocol)?

  public init() {
    decoder = Decoder(renderer: videoLayer.sampleBufferRenderer)
    videoLayer.videoGravity = .resize
    imageLayer.contentsGravity = .resize
    imageLayer.minificationFilter = .trilinear
    decoder.output.withLock { output in
      output = { [weak self] result in
        DispatchQueue.main.async { MainActor.assumeIsolated { self?.apply(result) } }
      }
    }
    decodeFailures = NotificationCenter.default.addObserver(
      forName: AVSampleBufferVideoRenderer.didFailToDecodeNotification,
      object: videoLayer.sampleBufferRenderer, queue: nil
    ) { [decoder] _ in decoder.fail() }
  }

  isolated deinit {
    if let decodeFailures { NotificationCenter.default.removeObserver(decodeFailures) }
  }

  /// H.264 parameter sets: a stream starts, or starts over.
  public nonisolated func configure(_ annexB: Data) { decoder.configure(annexB) }

  public nonisolated func decode(_ annexB: Data, isKeyframe: Bool) {
    decoder.decode(annexB, isKeyframe: isKeyframe)
  }

  /// A whole JPEG or PNG. One that comes before the last was drawn replaces it.
  public nonisolated func show(image: Data) { decoder.show(image) }

  /// Nothing, until the next picture.
  public nonisolated func clear() { decoder.clear() }

  private func apply(_ result: Decoder.Result) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    switch result {
    case .video(let width, let height):
      videoLayer.isHidden = false
      imageLayer.contents = nil
      onEvent?(.drew(width: width, height: height))
    case .image(let image, let isNewSize):
      videoLayer.isHidden = true
      imageLayer.contents = image
      if isNewSize { onEvent?(.drew(width: image.width, height: image.height)) }
    case .cleared:
      videoLayer.isHidden = true
      imageLayer.contents = nil
    case .failed: onEvent?(.failed)
    }
    CATransaction.commit()
  }
}

/// Everything about a picture that takes time, away from the main thread and in order.
private final class Decoder: @unchecked Sendable {
  enum Result: Sendable {
    case video(width: Int, height: Int)
    case image(CGImage, isNewSize: Bool)
    case cleared
    case failed
  }

  let output = Mutex<@Sendable (Result) -> Void>({ _ in })
  /// Counts `clear`: what was drawn before one is about another screen.
  private let clears = Atomic(0)
  private let queue = DispatchQueue(label: "dev.ryco.remote-picture", qos: .userInteractive)
  private let renderer: AVSampleBufferVideoRenderer
  private let nextImage = Mutex<Data?>(nil)

  // Only on `queue`.
  private var format: CMVideoFormatDescription?
  /// A stream has begun whose first picture is not there yet.
  private var awaitsPicture = false
  private var awaitsKeyframe = true
  /// Said so once; what follows is dropped until the next stream.
  private var hasFailed = false
  private var imageSize: (width: Int, height: Int)?
  /// The `clear` this queue has come to.
  private var drawing = 0

  init(renderer: AVSampleBufferVideoRenderer) { self.renderer = renderer }

  private func report(_ result: Result) {
    if drawing == clears.load(ordering: .relaxed) { output.withLock { $0 }(result) }
  }

  func configure(_ annexB: Data) {
    queue.async { [self] in
      // Also what a decoder needs that iOS stopped while the app was away.
      renderer.flush()
      reset()
      read(H264AccessUnit(annexB: annexB))
    }
  }

  private func reset() {
    format = nil
    awaitsPicture = true
    awaitsKeyframe = true
    hasFailed = false
  }

  /// Some encoders repeat the parameter sets in front of each keyframe.
  private func read(_ unit: H264AccessUnit) {
    guard let sequence = unit.sequenceParameters, let picture = unit.pictureParameters else {
      return
    }
    let next = CMVideoFormatDescription.h264(
      sequenceParameters: sequence, pictureParameters: picture)
    if let format, let next, !CMFormatDescriptionEqual(format, otherFormatDescription: next) {
      awaitsPicture = true
    }
    format = next ?? format
  }

  func decode(_ annexB: Data, isKeyframe: Bool) {
    queue.async { [self] in
      if hasFailed || (awaitsKeyframe && !isKeyframe) { return }
      let unit = H264AccessUnit(annexB: annexB)
      read(unit)
      guard !unit.samples.isEmpty else { return }
      guard renderer.status != .failed, !renderer.requiresFlushToResumeDecoding, let format,
        let sample = CMSampleBuffer.immediate(unit.samples, format: format)
      else { return stop() }
      awaitsKeyframe = false
      renderer.enqueue(sample)
      guard awaitsPicture else { return }
      awaitsPicture = false
      imageSize = nil
      let size = CMVideoFormatDescriptionGetDimensions(format)
      report(.video(width: Int(size.width), height: Int(size.height)))
    }
  }

  func fail() { queue.async { [self] in stop() } }

  private func stop() {
    guard !hasFailed else { return }
    hasFailed = true
    report(.failed)
  }

  func show(_ image: Data) {
    let isWaiting = nextImage.withLock { waiting in
      defer { waiting = image }
      return waiting != nil
    }
    if isWaiting { return }
    queue.async { [self] in
      guard let data = nextImage.withLock({ $0.take() }) else { return }
      let options = [kCGImageSourceShouldCache: false] as CFDictionary
      let decoded = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
      guard let source = CGImageSourceCreateWithData(data as CFData, options),
        let image = CGImageSourceCreateImageAtIndex(source, 0, decoded)
      else { return }
      let isNewSize = imageSize.map { $0 != (image.width, image.height) } ?? true
      imageSize = (image.width, image.height)
      report(.image(image, isNewSize: isNewSize))
    }
  }

  func clear() {
    nextImage.withLock { $0 = nil }
    let count = clears.wrappingAdd(1, ordering: .relaxed).newValue
    queue.async { [self] in
      drawing = count
      renderer.flush(removingDisplayedImage: true)
      reset()
      imageSize = nil
      report(.cleared)
    }
  }
}
