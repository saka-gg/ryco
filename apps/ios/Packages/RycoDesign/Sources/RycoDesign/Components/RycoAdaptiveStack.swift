import SwiftUI

/// Views beside each other, and below each other at the accessibility text sizes: there two of them
/// in one line would break inside a word.
public struct RycoAdaptiveStack<Content: View>: View {
  @Environment(\.dynamicTypeSize) private var textSize
  private let spacing: CGFloat
  private let stackedSpacing: CGFloat
  private let content: Content

  public init(
    spacing: CGFloat, stackedSpacing: CGFloat? = nil, @ViewBuilder content: () -> Content
  ) {
    self.spacing = spacing
    self.stackedSpacing = stackedSpacing ?? spacing
    self.content = content()
  }

  public var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: stackedSpacing))
      : AnyLayout(HStackLayout(spacing: spacing))
    layout { content }
  }
}
