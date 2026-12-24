import Foundation
import Observation

/// What one subscription shows, kept up to date by the core. Views read `state`
/// and `lists` and redraw for what they read. Letting go of the store ends the
/// subscription.
@MainActor @Observable public final class TopicStore<Topic: BridgeTopic> {
  /// Nil until the first snapshot, which a running core sends at once.
  public private(set) var state: Topic.State?
  public let lists = Topic.Lists()
  /// The core gave up on this subscription. It is over; what was shown stays.
  public private(set) var failure: BridgeError?

  @ObservationIgnored public let topic: Topic
  @ObservationIgnored private var sequence: Int?
  /// A snapshot was asked for: deltas until then belong to a value not held here.
  @ObservationIgnored private var isResyncing = false
  @ObservationIgnored private var registration: Registration?

  init(topic: Topic) {
    self.topic = topic
  }

  /// Ends the subscription now rather than with the last reference.
  public func cancel() {
    registration = nil
  }

  func register(onEnd: @escaping @Sendable () -> Void) {
    registration = Registration(onEnd: onEnd)
  }

  /// A new core numbers from the start again.
  func coreDidRestart() {
    if failure != nil { failure = nil }
    sequence = nil
    isResyncing = false
  }

  /// False when the held value cannot be brought up to date and a resync is due.
  func apply(_ update: TopicUpdate<Topic>) -> Bool {
    switch update {
    case .snapshot(let snapshot):
      isResyncing = false
      sequence = snapshot.seq
      do {
        try lists.replace(with: snapshot.lists)
      } catch {
        // A fresh snapshot would be the same; asking again would never end.
        failure = BridgeError(code: "internal", message: "This list could not be shown.")
        CoreLog.error("\(Topic.name) sent an impossible snapshot: \(error)")
        return true
      }
      if state != snapshot.state { state = snapshot.state }
      return true
    case .delta(let delta):
      if isResyncing { return true }
      guard let sequence, delta.seq == sequence + 1 else { return resync("a missed delta") }
      self.sequence = delta.seq
      if let changes = delta.lists {
        do {
          try lists.apply(changes)
        } catch {
          return resync("\(error)")
        }
      }
      if let next = delta.state { state = next }
      return true
    case .unreadable(let reason):
      return resync(reason)
    case .failed(let error):
      failure = error
      return true
    }
  }

  private func resync(_ reason: String) -> Bool {
    if isResyncing { return true }
    isResyncing = true
    CoreLog.error("\(Topic.name) starts over after \(reason).")
    return false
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
  case unreadable(String)

  init(kind: CoreMessageKind, body: Data) {
    let decoder = JSONDecoder()
    do {
      switch kind {
      case .snapshot: self = .snapshot(try decoder.decode(TopicSnapshot<Topic>.self, from: body))
      case .delta: self = .delta(try decoder.decode(TopicDelta<Topic>.self, from: body))
      case .failed: self = .failed(try decoder.decode(ErrorBody.self, from: body).error)
      default: self = .unreadable("an unexpected \(kind.rawValue)")
      }
    } catch where kind == .snapshot {
      // The contracts match, so another snapshot would be as unreadable.
      CoreLog.error("\(Topic.name) sent an unreadable snapshot: \(error)")
      self = .failed(BridgeError(code: "internal", message: "This could not be shown."))
    } catch {
      self = .unreadable("an unreadable \(kind.rawValue): \(error)")
    }
  }
}
