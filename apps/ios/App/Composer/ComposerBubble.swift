import RycoDesign
import SwiftUI

/// The composer while the reader scrolls back: a tap brings it back, ready to write.
struct ComposerBubble: View {
  nonisolated static let height: CGFloat = 44

  let isShown: Bool
  let action: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x2) {
        RycoSymbol("pencil", size: 15).foregroundStyle(.ryco.iconMuted)
        Text("Message").rycoFont(size: 14).foregroundStyle(.ryco.foregroundMuted)
      }
      .padding(.leading, .ryco.x3)
      .padding(.trailing, .ryco.x4)
      .frame(height: Self.height - 2)
      .rycoGlass(in: .capsule)
      .contentShape(RycoTouchShape(.capsule))
      // Its height is fixed, so larger text would run out of it.
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
    .buttonStyle(.rycoPress(opacity: 0.8))
    .accessibilityLabel("Write a message")
    .accessibilityIdentifier("composer.bubble")
    .modifier(BubbleEffect(progress: isShown ? 1 : 0))
    .animation(reduceMotion ? nil : .composerBubble, value: isShown)
    .allowsHitTesting(isShown)
    .accessibilityHidden(!isShown)
  }
}

private struct BubbleEffect: ViewModifier, Animatable {
  var progress: CGFloat

  nonisolated var animatableData: CGFloat {
    get { progress }
    set { progress = newValue }
  }

  func body(content: Content) -> some View {
    content
      .scaleEffect(0.6 + 0.4 * progress, anchor: .bottomTrailing)
      .opacity(min(1, max(0, 1.6 * progress - 0.3)))
  }
}

/// The conversation's last lines fade out under the bubble instead of running into the edge.
struct ComposerFade: View {
  var body: some View {
    LinearGradient(
      stops: [
        .init(color: .ryco.screen.opacity(0), location: 0),
        .init(color: .ryco.screen, location: 0.55),
        .init(color: .ryco.screen, location: 1),
      ], startPoint: .top, endPoint: .bottom
    )
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}
