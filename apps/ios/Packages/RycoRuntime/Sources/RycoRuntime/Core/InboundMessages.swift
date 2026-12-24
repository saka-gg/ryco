import Foundation
import Synchronization

/// The kinds of `CoreMessages`.
enum CoreMessageKind: String, Sendable {
  case ready, result, error, snapshot, delta, failed
}

/// Decodes the core's messages off the main thread and applies them on it, one
/// after the other in the order they were sent.
final class InboundMessages: Sendable {
  /// Reads a body, off the main actor, and returns what to do with it on the main actor.
  typealias Handler = @Sendable (CoreMessageKind, Data) -> (@MainActor @Sendable () -> Void)

  private struct Message: Sendable {
    let kind: CoreMessageKind
    let id: Int
    let body: String
  }

  private let handlers = Mutex<[Int: Handler]>([:])
  private let continuation: AsyncStream<Message>.Continuation

  init() {
    let (messages, continuation) = AsyncStream<Message>.makeStream()
    self.continuation = continuation
    Task.detached(priority: .userInitiated) { [weak self] in
      for await message in messages {
        guard let handler = self?.handlers.withLock({ $0[message.id] }) else { continue }
        await handler(message.kind, Data(message.body.utf8))()
      }
    }
  }

  deinit { continuation.finish() }

  func setHandler(_ handler: Handler?, for id: Int) {
    handlers.withLock { $0[id] = handler }
  }

  func post(kind: String, id: Int, body: String) {
    guard let kind = CoreMessageKind(rawValue: kind) else {
      CoreLog.error("The core sent an unknown message kind: \(kind)")
      return
    }
    continuation.yield(Message(kind: kind, id: id, body: body))
  }
}
