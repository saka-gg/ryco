import RycoDesign
import SwiftUI

extension View {
  /// Lets the rows of a tab's first screen scroll away under the glass tab bar instead of being
  /// read through it.
  func tabBarFade(isShown: Bool = true) -> some View {
    overlay { if isShown { TabBarFade() } }
  }
}

private struct TabBarFade: View {
  /// How far above the bar the rows start to fade.
  private let reach: CGFloat = .ryco.x4

  var body: some View {
    GeometryReader { proxy in
      let bar = proxy.safeAreaInsets.bottom
      let height = reach + bar
      LinearGradient(
        stops: [
          .init(color: .ryco.screen.opacity(0), location: 0),
          .init(color: .ryco.screen.opacity(0.8), location: reach / height),
          .init(color: .ryco.screen, location: min(1, (reach + .ryco.x6) / height)),
        ], startPoint: .top, endPoint: .bottom
      )
      .frame(height: height)
      .offset(y: proxy.size.height - reach)
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}
