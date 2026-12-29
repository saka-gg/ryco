import ActivityKit
import Foundation
import RycoGlance
import RycoRuntime

/// The Live Activity as the core asks for it. The core decides when there is a card and what it
/// says; the extension draws it. Its tokens go to the core and nowhere else, and never into a log.
struct AgentCards: LiveActivities {
  private typealias Card = Activity<AgentActivityAttributes>

  private enum Failure: LocalizedError {
    case refused, gone, unreadable

    var errorDescription: String? {
      switch self {
      case .refused: "iOS did not start the Live Activity."
      case .gone: "The Live Activity has ended."
      case .unreadable: "The Live Activity's state could not be read."
      }
    }
  }

  func cards() async -> [HostLiveActivityCard] {
    Card.activities.filter(Self.showsWork).map {
      HostLiveActivityCard(
        activityId: $0.id, updatedAt: $0.content.state.updatedAt,
        staleAt: $0.content.staleDate.map { $0.timeIntervalSince1970 * 1000 })
    }
  }

  func start(_ card: HostLiveActivityStartCall) async throws -> String {
    let content = ActivityContent(
      state: try Self.state(card.state), staleDate: Self.date(card.staleAt))
    if card.pushUpdates,
      let activity = try? Card.request(
        attributes: AgentActivityAttributes(), content: content, pushType: .token)
    {
      return activity.id
    }
    guard
      let activity = try? Card.request(
        attributes: AgentActivityAttributes(), content: content, pushType: nil)
    else { throw Failure.refused }
    return activity.id
  }

  func update(_ card: HostLiveActivityUpdateCall) async throws {
    // iOS takes an update for an ended card and shows nothing.
    guard let activity = Self.activity(card.activityId), Self.showsWork(activity) else {
      throw Failure.gone
    }
    // The time orders it among the Hub's updates.
    await activity.update(
      ActivityContent(state: try Self.state(card.state), staleDate: Self.date(card.staleAt)),
      alertConfiguration: nil, timestamp: Self.date(card.updatedAt))
  }

  func end(_ card: HostLiveActivityEndCall) async throws {
    guard let activity = Self.activity(card.activityId) else { return }
    let last = try card.state.map { ActivityContent(state: try Self.state($0), staleDate: nil) }
    await activity.end(
      last, dismissalPolicy: card.dismissAt.map { .after(Self.date($0)) } ?? .immediate)
  }

  func dismissAll(endedOnly: Bool) async {
    for activity in Card.activities
    where activity.activityState != .dismissed && (!endedOnly || activity.activityState == .ended) {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  /// From launch on, also for a card that an earlier launch or a push started.
  func events() -> AsyncStream<LiveActivityEvent> {
    let (events, continuation) = AsyncStream<LiveActivityEvent>.makeStream()
    continuation.yield(
      .permission(.init(allowed: ActivityAuthorizationInfo().areActivitiesEnabled)))
    let task = Task {
      await withTaskGroup(of: Void.self) { group in
        group.addTask {
          let info = ActivityAuthorizationInfo()
          for await allowed in info.activityEnablementUpdates {
            continuation.yield(.permission(.init(allowed: allowed)))
          }
        }
        group.addTask {
          for await token in Card.pushToStartTokenUpdates {
            continuation.yield(.startToken(.init(token: Self.hex(token))))
          }
        }
        group.addTask {
          await withTaskGroup(of: Void.self) { cards in
            var followed: Set<String> = []
            func follow(_ id: String, in cards: inout TaskGroup<Void>) {
              guard followed.insert(id).inserted else { return }
              cards.addTask { await Self.followToken(of: id, into: continuation) }
            }
            for activity in Card.activities where Self.showsWork(activity) {
              follow(activity.id, in: &cards)
            }
            for await activity in Card.activityUpdates { follow(activity.id, in: &cards) }
          }
        }
      }
    }
    continuation.onTermination = { _ in task.cancel() }
    return events
  }

  /// Every update token of a card, and that there is none once it ended.
  private static func followToken(
    of id: String, into events: AsyncStream<LiveActivityEvent>.Continuation
  ) async {
    await withTaskGroup(of: Void.self) { group in
      group.addTask {
        guard let activity = activity(id) else { return }
        for await token in activity.pushTokenUpdates {
          events.yield(.token(.init(activityId: id, token: hex(token))))
        }
      }
      group.addTask {
        guard let activity = activity(id) else { return }
        for await state in activity.activityStateUpdates
        where state == .ended || state == .dismissed { return }
      }
      // A card without push has no token stream to wait for, so its end is what counts.
      await group.next()
      if let activity = activity(id), showsWork(activity) { await group.next() }
      group.cancelAll()
    }
    events.yield(.token(.init(activityId: id, token: nil)))
  }

  private static func showsWork(_ activity: Card) -> Bool {
    activity.activityState == .active || activity.activityState == .stale
  }

  private static func activity(_ id: String) -> Card? { Card.activities.first { $0.id == id } }

  private static func state(_ json: String) throws -> AgentActivityState {
    guard
      let state = try? JSONDecoder().decode(AgentActivityState.self, from: Data(json.utf8)),
      let fitted = state.fitted()
    else { throw Failure.unreadable }
    return fitted
  }

  private static func date(_ milliseconds: Double) -> Date {
    Date(timeIntervalSince1970: milliseconds / 1000)
  }

  private static func hex(_ token: Data) -> String {
    token.map { String(format: "%02x", $0) }.joined()
  }
}
