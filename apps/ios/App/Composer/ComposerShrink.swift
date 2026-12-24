import Observation
import SwiftUI

/// When the composer shrinks into the "Message" bubble, so that a reader scrolling back through
/// the chat gets the whole screen, and when it comes back.
@MainActor @Observable final class ComposerShrink {
  /// Within this distance of the end the composer is always there.
  private static let restoreDistance: CGFloat = 40
  /// A smaller move up is jitter, not the reader scrolling back.
  private static let minimumStep: CGFloat = 2
  /// The list grows when the composer shrinks. The end must stay out of reach then, or the two
  /// would toggle.
  private static let slack: CGFloat = 24

  private(set) var isShrunk = false
  /// The whole composer's height, which the list gains.
  @ObservationIgnored var height: CGFloat = 0
  @ObservationIgnored private var lastOffset: CGFloat?

  /// The reader writes, or picks a command: it stays, until the next scroll back.
  var isHeld = false {
    didSet { if isHeld { isShrunk = false } }
  }

  /// The conversation scrolled.
  ///
  /// - Parameters:
  ///   - offset: the top edge of what is visible.
  ///   - distanceFromEnd: what is left below it.
  ///   - byReader: the reader's drag or its momentum moves it, not an arriving message.
  func didScroll(to offset: CGFloat, distanceFromEnd: CGFloat, byReader: Bool) {
    let movedUp = lastOffset.map { offset < $0 - Self.minimumStep } ?? false
    lastOffset = offset
    if distanceFromEnd <= Self.restoreDistance {
      if isShrunk { isShrunk = false }
    } else if !isShrunk, !isHeld, movedUp, byReader,
      distanceFromEnd > Self.restoreDistance + height + Self.slack
    {
      isShrunk = true
    }
  }

  func expand() { isShrunk = false }
}

extension Animation {
  /// The Expo app's spring (damping 26, mass 0.9) stops at its end where SwiftUI's would pass it;
  /// this is the damping at which the same spring does not.
  static let composerShrink = Animation.interpolatingSpring(mass: 0.9, stiffness: 280, damping: 31.7)
  static let composerBubble = Animation.interpolatingSpring(mass: 0.8, stiffness: 260, damping: 15)
}

/// The composer folding toward the bubble at the bottom right, and handing its room to the list.
/// What stays of its height is the bubble's place.
struct ComposerFold: Layout, Animatable {
  /// The bubble and 10 pt above it.
  static let bubbleRoom: CGFloat = ComposerBubble.height + 10

  /// 0 is the full composer, 1 the bubble.
  var progress: CGFloat
  var bottomMargin: CGFloat

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(progress, bottomMargin) }
    set { (progress, bottomMargin) = (newValue.first, newValue.second) }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let size = content(subviews, proposal)
    let room = Self.bubbleRoom + bottomMargin
    return CGSize(width: size.width, height: max(0, size.height + (room - size.height) * progress))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    // Invisible, it still took the touches meant for the list and its button to the latest message,
    // also without hit testing. So it leaves the screen once it is folded.
    let away: CGFloat = progress > 0.99 ? 2000 : 0
    for subview in subviews {
      subview.place(
        at: CGPoint(x: bounds.minX, y: bounds.maxY + away), anchor: .bottomLeading,
        proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
  }

  private func content(_ subviews: Subviews, _ proposal: ProposedViewSize) -> CGSize {
    subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) ?? .zero
  }
}

/// How the composer looks on its way to the bubble.
struct ComposerFoldEffect: ViewModifier, Animatable {
  var progress: CGFloat

  nonisolated var animatableData: CGFloat {
    get { progress }
    set { progress = newValue }
  }

  func body(content: Content) -> some View {
    content
      .scaleEffect(1 - 0.3 * progress, anchor: .bottomTrailing)
      .opacity(min(1, max(0, 1 - 1.5 * progress)))
  }
}
