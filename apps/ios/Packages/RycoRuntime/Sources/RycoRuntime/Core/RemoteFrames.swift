import Foundation
import Synchronization

/// `RemoteFrameKind` in packages/mobile-core/src/remoteScreens/remoteFrames.ts explains each.
public enum RemoteFrameKind: String, Sendable {
  case videoConfig = "video-config"
  case videoKey = "video-key"
  case videoDelta = "video-delta"
  case image
  case clear
}

/// The pictures of the remote screens on their way from the core to the views that draw them.
/// Nothing is kept: a picture without a receiver is gone.
public final class RemoteFrames: Sendable {
  /// Called on the JavaScript thread, which must not wait for it.
  public typealias Receiver = @Sendable (RemoteFrameKind, Data) -> Void

  private let receivers = Mutex<[String: Receiver]>([:])

  init() {}

  /// Connects a view to the stream it made up; before the topic that names it is opened, or the
  /// first pictures are lost.
  public func connect(_ streamId: String, to receiver: @escaping Receiver) {
    receivers.withLock { $0[streamId] = receiver }
  }

  public func disconnect(_ streamId: String) {
    _ = receivers.withLock { $0.removeValue(forKey: streamId) }
  }

  /// - Parameter data: only read when somebody wants it.
  func show(_ streamId: String, _ kind: String, data: () -> Data?) {
    guard let receiver = receivers.withLock({ $0[streamId] }) else { return }
    guard let kind = RemoteFrameKind(rawValue: kind) else {
      CoreLog.error("The core sent an unknown kind of picture: \(kind)")
      return
    }
    receiver(kind, data() ?? Data())
  }
}
