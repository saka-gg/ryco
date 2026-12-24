import Foundation
import Observation

/// What a view shows for a topic. Switch over it: a topic can fail before it has
/// ever shown anything, and a view that only looks at `state` then waits forever.
public enum TopicStatus<State: Equatable & Sendable>: Equatable, Sendable {
  /// No answer from the core yet.
  case loading
  /// There is nothing to show. Say why, and offer `TopicStore.retry()`.
  case failed(BridgeError)
  /// With a `failure`, this and the lists are the last value the core could give.
  case showing(State, failure: BridgeError?)
}

/// What one subscription shows, kept up to date by the core. Views read `status`
/// and `lists` and redraw for what they read. Letting go of the store ends the
/// subscription.
///
/// A failure does not end it. The next change in the core shows the topic again,
/// and so does `retry()`. A restart of the core starts over.
@MainActor @Observable public final class TopicStore<Topic: BridgeTopic> {
  /// Nil until the first snapshot. Only for a view that is on screen because
  /// `status` is `showing`; nil alone does not tell loading from failed.
  public private(set) var state: Topic.State?
  public let lists = Topic.Lists()
  /// Why the topic is not up to date. What was shown before stays.
  public private(set) var failure: BridgeError?
  /// A snapshot was asked for: deltas until then belong to a value not held here.
  public private(set) var isRetrying = false

  public var status: TopicStatus<Topic.State> {
    if let state { return .showing(state, failure: failure) }
    return failure.map { .failed($0) } ?? .loading
  }

  @ObservationIgnored public let topic: Topic
  @ObservationIgnored private var sequence: Int?
  @ObservationIgnored private var registration: Registration?
  /// Asks the core for a snapshot; false when there is no core to ask.
  @ObservationIgnored private var requestSnapshot: @MainActor () -> Bool = { false }
  /// A core that keeps sending what cannot be read is not asked for all of it with
  /// every change.
  @ObservationIgnored private let retryInterval: Duration
  @ObservationIgnored private var scheduledRetry: Task<Void, Never>?

  init(topic: Topic, retryInterval: Duration = .seconds(1)) {
    self.topic = topic
    self.retryInterval = retryInterval
  }

  /// Ends the subscription now rather than with the last reference.
  public func cancel() {
    registration = nil
    scheduledRetry?.cancel()
  }

  /// Asks the core for the whole value again. `isRetrying` until it has answered,
  /// with the value or another failure. Without a running core this does nothing;
  /// the topic comes back with the core.
  public func retry() {
    scheduledRetry?.cancel()
    scheduledRetry = nil
    guard registration != nil, !isRetrying else { return }
    if requestSnapshot() { isRetrying = true }
  }

  func register(
    requestSnapshot: @escaping @MainActor () -> Bool, onEnd: @escaping @Sendable () -> Void
  ) {
    self.requestSnapshot = requestSnapshot
    registration = Registration(onEnd: onEnd)
  }

  /// A new core numbers from the start again.
  func coreDidRestart() {
    scheduledRetry?.cancel()
    scheduledRetry = nil
    if failure != nil { failure = nil }
    if isRetrying { isRetrying = false }
    sequence = nil
  }

  func apply(_ update: TopicUpdate<Topic>) {
    switch update {
    case .snapshot(let snapshot):
      do {
        try lists.replace(with: snapshot.lists)
      } catch {
        fail(.unreadable("\(error)", topic: Topic.name))
        return
      }
      settleRetry()
      sequence = snapshot.seq
      if state != snapshot.state { state = snapshot.state }
      if failure != nil { failure = nil }
    case .delta(let delta):
      if isRetrying { return }
      guard failure == nil else {
        // Something changed, so the next snapshot may be one that can be shown.
        retryLater()
        return
      }
      guard let sequence, delta.seq == sequence + 1 else { return startOver("a missed delta") }
      self.sequence = delta.seq
      if let changes = delta.lists {
        do {
          try lists.apply(changes)
        } catch {
          return startOver("\(error)")
        }
      }
      if let next = delta.state { state = next }
    case .unreadableDelta(let reason):
      if failure == nil { startOver(reason) } else { retryLater() }
    case .failed(let error):
      fail(error)
    }
  }

  func fail(_ error: BridgeError) {
    settleRetry()
    sequence = nil
    failure = error
  }

  private func settleRetry() {
    scheduledRetry?.cancel()
    scheduledRetry = nil
    if isRetrying { isRetrying = false }
  }

  private func startOver(_ reason: String) {
    if isRetrying { return }
    CoreLog.error("\(Topic.name) starts over after \(reason).")
    retry()
  }

  private func retryLater() {
    guard scheduledRetry == nil, !isRetrying else { return }
    scheduledRetry = Task { [weak self, retryInterval] in
      try? await Task.sleep(for: retryInterval)
      if !Task.isCancelled { self?.retry() }
    }
  }
}

/// Ends a subscription when its store goes away.
private final class Registration: Sendable {
  private let onEnd: @Sendable () -> Void

  init(onEnd: @escaping @Sendable () -> Void) {
    self.onEnd = onEnd
  }

  deinit { onEnd() }
}

struct TopicSnapshot<Topic: BridgeTopic>: Decodable, Sendable {
  let seq: Int
  let state: Topic.State
  let lists: Topic.Lists.Snapshot
}

struct TopicDelta<Topic: BridgeTopic>: Decodable, Sendable {
  let seq: Int
  let state: Topic.State?
  let lists: Topic.Lists.Delta?
}

struct ErrorBody: Decodable, Sendable {
  let error: BridgeError
}

enum TopicUpdate<Topic: BridgeTopic>: Sendable {
  case snapshot(TopicSnapshot<Topic>)
  case delta(TopicDelta<Topic>)
  case failed(BridgeError)
  case unreadableDelta(String)

  init(kind: CoreMessageKind, body: Data) {
    let decoder = JSONDecoder()
    do {
      switch kind {
      case .snapshot: self = .snapshot(try decoder.decode(TopicSnapshot<Topic>.self, from: body))
      case .failed: self = .failed(try decoder.decode(ErrorBody.self, from: body).error)
      default: self = .delta(try decoder.decode(TopicDelta<Topic>.self, from: body))
      }
    } catch {
      let reason = describeUnreadable(error, in: body)
      // Another snapshot of the same value would be as unreadable.
      self =
        kind == .delta
        ? .unreadableDelta("an unreadable delta: \(reason)")
        : .failed(.unreadable(reason, topic: Topic.name))
    }
  }
}

extension BridgeError {
  /// The core sent a value this app cannot show. `detail` says which row and field.
  fileprivate static func unreadable(_ detail: String, topic: String) -> BridgeError {
    CoreLog.error("\(topic) sent a value that cannot be shown: \(detail)")
    return BridgeError(code: "unreadable", message: "This could not be shown.", detail: detail)
  }
}
