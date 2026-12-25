import Observation
import SwiftUI

/// Whether the chips over the list show: they leave while the list goes down, and come back with
/// the first movement up. Only a change of `isHidden` is worth a new frame, not every offset.
@MainActor @Observable final class ChipsReveal {
  /// How far the list goes one way before the chips follow.
  static let distance: CGFloat = 24

  private(set) var isHidden = false
  @ObservationIgnored private var last: CGFloat = 0
  /// Where the list last changed its direction.
  @ObservationIgnored private var turn: CGFloat = 0

  /// - Parameters:
  ///   - offset: how far the list is scrolled; below 0 while it is pulled down.
  ///   - end: the offset at which it ends. What goes past it bounces back and means nothing.
  func scrolled(to offset: CGFloat, end: CGFloat) {
    let offset = min(offset, max(0, end))
    if (offset > last) == isHidden { turn = offset }
    last = offset
    if offset < 12 {
      show()
    } else if !isHidden, offset - turn > Self.distance {
      isHidden = true
      turn = offset
    } else if isHidden, turn - offset > Self.distance {
      show()
      turn = offset
    }
  }

  /// Another list came in.
  func reset() {
    last = 0
    turn = 0
    show()
  }

  private func show() { if isHidden { isHidden = false } }
}
