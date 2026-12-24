import Foundation
import os

#if os(iOS)
  import UIKit
#endif

/// A short stretch of background time, so the Hub connections survive an app
/// switch (`apps/mobile/modules/ryco-app-runtime`). The connection policy in the
/// runtime decides when to ask and when to end it.
///
/// iOS may take the time back early. The stay then reports that and gives the
/// background task back at once, as iOS requires.
public final class BackgroundStay: Sendable {
  struct System: Sendable {
    /// Returns nil when iOS grants no time.
    var begin: @Sendable (_ name: String, _ expire: @escaping @Sendable () -> Void) -> Int?
    var end: @Sendable (_ task: Int) -> Void
  }

  private struct State {
    var task: Int?
    var ended = false
    var expired = false
  }

  private let system: System
  private let onExpiring: @Sendable () -> Void
  private let state = OSAllocatedUnfairLock(initialState: State())

  #if os(iOS)
    /// Nil when iOS grants no background time. `onExpiring` runs at most once,
    /// and never when `end` came first. `end` may be called on any thread.
    @MainActor public static func begin(
      name: String = "ryco-hub-connections", onExpiring: @escaping @Sendable () -> Void
    ) -> BackgroundStay? {
      begin(name: name, system: .application(.shared), onExpiring: onExpiring)
    }
  #endif

  static func begin(
    name: String, system: System, onExpiring: @escaping @Sendable () -> Void
  ) -> BackgroundStay? {
    let stay = BackgroundStay(system: system, onExpiring: onExpiring)
    guard let task = system.begin(name, { [weak stay] in stay?.expire() }) else { return nil }
    stay.started(task)
    return stay
  }

  private init(system: System, onExpiring: @escaping @Sendable () -> Void) {
    self.system = system
    self.onExpiring = onExpiring
  }

  deinit { end() }

  /// Whether iOS took the time back before `end`.
  public var expiredByPlatform: Bool { state.withLock { $0.expired } }

  public func end() {
    finish()
  }

  private func started(_ task: Int) {
    let alreadyOver = state.withLock { state in
      if !state.ended { state.task = task }
      return state.ended
    }
    // Expired before `begin` returned the task.
    if alreadyOver { system.end(task) }
  }

  private func expire() {
    let first = state.withLock { state in
      guard !state.ended else { return false }
      state.expired = true
      return true
    }
    guard first else { return }
    onExpiring()
    finish()
  }

  private func finish() {
    let task = state.withLock { state in
      state.ended = true
      defer { state.task = nil }
      return state.task
    }
    if let task { system.end(task) }
  }
}

#if os(iOS)
  extension BackgroundStay.System {
    static func application(_ application: UIApplication) -> BackgroundStay.System {
      BackgroundStay.System(
        begin: { name, expire in
          let task = application.beginBackgroundTask(withName: name) { expire() }
          return task == .invalid ? nil : task.rawValue
        },
        end: { application.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: $0)) }
      )
    }
  }
#endif
