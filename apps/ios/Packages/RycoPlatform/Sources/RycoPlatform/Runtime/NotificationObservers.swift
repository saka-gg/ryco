import Foundation

/// Notification observers that go away with their owner.
final class NotificationObservers: @unchecked Sendable {
  // Written while the owner is set up, then only read by `deinit`.
  private var tokens: [any NSObjectProtocol] = []

  /// Handlers run on the main thread.
  @MainActor func onMain(
    _ name: Notification.Name, object: AnyObject? = nil,
    _ handler: @escaping @MainActor @Sendable (Notification) -> Void
  ) {
    tokens.append(
      NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) {
        nonisolated(unsafe) let notification = $0
        MainActor.assumeIsolated { handler(notification) }
      })
  }

  deinit {
    for token in tokens { NotificationCenter.default.removeObserver(token) }
  }
}
