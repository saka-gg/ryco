import Foundation
import Synchronization

/// The kinds of `CoreMessages`.
enum CoreMessageKind: String, Sendable {
  case ready, result, error, snapshot, delta, failed
}

/// Decodes one core's messages off the main thread and applies them on it, one
/// after the other in the order they were sent. A message whose handler is gone or
/// replaced by the time it would be applied is dropped, decoded or not.
final class InboundMessages: Sendable {
  /// Reads a body, off the main actor, and returns what to do with it on the main actor.
  typealias Handler = @Sendable (CoreMessageKind, Data) -> (@MainActor @Sendable () -> Void)

  private struct Message: Sendable {
    let kind: CoreMessageKind
    let id: Int
    let body: String
  }

  private struct Registration {
    let token = UUID()
    let handle: Handler
  }

  private struct State {
    var handlers: [Int: Registration] = [:]
    var isClosed = false
  }

  private let state = Mutex(State())
  private let continuation: AsyncStream<Message>.Continuation

  init() {
    let (messages, continuation) = AsyncStream<Message>.makeStream()
    self.continuation = continuation
    Task.detached(priority: .userInitiated) { [weak self] in
      for await message in messages {
        guard let handler = self?.handler(for: message.id) else { continue }
        let apply = handler.handle(message.kind, Data(message.body.utf8))
        await MainActor.run {
          if self?.handler(for: message.id)?.token == handler.token { apply() }
        }
      }
    }
  }

  deinit { continuation.finish() }

  private func handler(for id: Int) -> Registration? {
    state.withLock { $0.handlers[id] }
  }

  func setHandler(_ handler: Handler?, for id: Int) {
    state.withLock { state in
      guard !state.isClosed else { return }
      state.handlers[id] = handler.map { Registration(handle: $0) }
    }
  }

  /// Nothing of this core is applied from here on, however long its thread is
  /// still busy. On the main actor, so not in the middle of applying something.
  @MainActor func close() {
    state.withLock { $0 = State(isClosed: true) }
    continuation.finish()
  }

  func post(kind: String, id: Int, body: String) {
    guard let kind = CoreMessageKind(rawValue: kind) else {
      CoreLog.error("The core sent an unknown message kind: \(kind)")
      return
    }
    continuation.yield(Message(kind: kind, id: id, body: body))
  }
}
