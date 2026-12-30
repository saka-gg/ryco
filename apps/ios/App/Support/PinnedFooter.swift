import SwiftUI

extension View {
  /// Keeps a page's main action in sight, below what scrolls. At the largest text sizes it would
  /// take most of the screen: there the page ends with it instead, see `InlineFooter`.
  func pinnedFooter(@ViewBuilder _ footer: () -> some View) -> some View {
    modifier(PinnedFooter(footer: footer()))
  }
}

private struct PinnedFooter<Footer: View>: ViewModifier {
  let footer: Footer

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  func body(content: Content) -> some View {
    content.safeAreaInset(edge: .bottom, spacing: 0) {
      if !dynamicTypeSize.isAccessibilitySize { footer }
    }
  }
}

/// The same footer as the last thing on the page, for the sizes `pinnedFooter` leaves to it.
struct InlineFooter<Footer: View>: View {
  @ViewBuilder let footer: Footer

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if dynamicTypeSize.isAccessibilitySize {
      footer.padding(.horizontal, -.ryco.pageInset)
    }
  }
}
