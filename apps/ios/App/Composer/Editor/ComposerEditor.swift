import RycoDesign
import SwiftUI

/// The composer's text field: as tall as its text between three and seven lines, then it scrolls.
struct ComposerEditor: UIViewRepresentable {
  /// At the default text size; it follows the reader's own size as the text does. Dynamic Type
  /// makes the lines taller but adds no empty ones, which would leave little of the chat.
  private static let minimumHeight: CGFloat = 70
  private static let maximumLines: CGFloat = 7

  let model: ComposerModel
  let placeholder: String

  @Environment(\.rycoTypography) private var typography

  func makeUIView(context: Context) -> ComposerTextView {
    let view = ComposerTextView()
    model.field.attach(view)
    return view
  }

  func updateUIView(_ view: ComposerTextView, context: Context) {
    view.fonts = ComposerEditorFonts(
      scale: typography.fontSize(.footnote) / RycoTextStyle.footnote.fontSize)
    view.placeholder = placeholder
    // The placeholder is gone once there is text.
    view.accessibilityLabel = placeholder
  }

  func sizeThatFits(
    _ proposal: ProposedViewSize, uiView: ComposerTextView, context: Context
  ) -> CGSize? {
    guard let width = proposal.width, width > 0, width < .infinity else { return nil }
    let content = uiView.sizeThatFits(CGSize(width: width, height: .infinity)).height
    let maximum = uiView.fonts.lineHeight * Self.maximumLines
    let minimum = Self.minimumHeight * typography.baseSize / RycoTypography.defaultBaseSize
    return CGSize(width: width, height: min(maximum, max(minimum, ceil(content))))
  }
}
