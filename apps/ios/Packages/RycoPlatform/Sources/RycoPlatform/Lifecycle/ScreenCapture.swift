#if os(iOS)
  import UIKit

  /// Whether iOS reports the screen as recorded, mirrored or shared, for sharing
  /// mode (docs/sharing-mode.md). Screenshots are not captures.
  @MainActor
  public enum ScreenCapture {
    public static var isCaptured: Bool { UIScreen.main.isCaptured }

    /// The new value after each change; observing ends with the stream.
    public static func changes() -> AsyncStream<Bool> {
      let (stream, continuation) = AsyncStream.makeStream(
        of: Bool.self, bufferingPolicy: .bufferingNewest(1))
      let observers = NotificationObservers()
      observers.onMain(UIScreen.capturedDidChangeNotification) { _ in
        continuation.yield(UIScreen.main.isCaptured)
      }
      continuation.onTermination = { _ in withExtendedLifetime(observers) {} }
      return stream
    }
  }
#endif
