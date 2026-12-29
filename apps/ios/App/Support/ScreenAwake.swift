import UIKit

/// Keeps the phone from locking itself while somebody talks or listens to it: nobody touches the
/// screen then, and a locked phone ends the one and pauses the other.
@MainActor final class ScreenAwake {
  enum Reason { case dictation, reading }

  static let shared = ScreenAwake()

  private var reasons = Set<Reason>()

  func set(_ isNeeded: Bool, for reason: Reason) {
    guard isNeeded != reasons.contains(reason) else { return }
    if isNeeded { reasons.insert(reason) } else { reasons.remove(reason) }
    UIApplication.shared.isIdleTimerDisabled = !reasons.isEmpty
  }
}
