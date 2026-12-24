import RycoDesign
import RycoMarkdown
import RycoRuntime
import UIKit

// The drawing follows `RycoComposerEditorView.swift` of the Expo app's editor module, which is a copy
// of T3 Code's (MIT, see THIRD_PARTY_NOTICES.md).

/// A mention or skill in the composer's text, drawn as one character that stands for its source.
final class ComposerChipAttachment: NSTextAttachment {
  let source: String
  let chip: ComposerChip

  @MainActor init(source: String, chip: ComposerChip, fonts: ComposerEditorFonts, traits: UITraitCollection) {
    self.source = source
    self.chip = chip
    super.init(data: nil, ofType: nil)
    let image = Self.image(for: chip, font: fonts.chip, traits: traits)
    self.image = image
    accessibilityLabel = chip.label
    bounds = CGRect(
      origin: CGPoint(x: 0, y: floor((fonts.text.capHeight - image.size.height) / 2 + fonts.lift)),
      size: image.size)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }

  private static let height: CGFloat = 24
  private static let padding: CGFloat = 9
  private static let iconSize: CGFloat = 14
  private static let gap: CGFloat = 5

  @MainActor private static func image(
    for chip: ComposerChip, font: UIFont, traits: UITraitCollection
  ) -> UIImage {
    let isSkill = chip.kind == .skill
    func color(_ skill: RycoColorToken, _ other: RycoColorToken) -> UIColor {
      (isSkill ? skill : other).platformColor.resolvedColor(with: traits)
    }
    let textColor = color(.inlineSkillForeground, .foreground)
    let icon = icon(for: chip)?.withTintColor(color(.inlineSkillForeground, .iconMuted))
    let label = chip.label as NSString
    let text = label.size(withAttributes: [.font: font])
    // A larger text size needs a taller chip.
    let height = max(height, ceil(font.lineHeight) + 4)
    let start = padding + iconSize + gap
    let size = CGSize(width: ceil(start + text.width + padding), height: height)
    let format = UIGraphicsImageRendererFormat(for: traits)
    format.opaque = false
    return UIGraphicsImageRenderer(size: size, format: format).image { _ in
      let shape = UIBezierPath(
        roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 0.5), cornerRadius: 7)
      color(.inlineSkillBackground, .subtle).setFill()
      shape.fill()
      color(.inlineSkillBorder, .border).setStroke()
      shape.stroke()
      icon?.draw(
        in: CGRect(x: padding, y: (height - iconSize) / 2, width: iconSize, height: iconSize))
      label.draw(
        at: CGPoint(x: start, y: (height - text.height) / 2),
        withAttributes: [.font: font, .foregroundColor: textColor])
    }
  }

  @MainActor private static func icon(for chip: ComposerChip) -> UIImage? {
    switch chip.kind {
    case .file: RycoFileIcon.image(for: chip.label)
    case .chat: symbol("text.bubble")
    case .skill: symbol("cube")
    }
  }

  @MainActor private static func symbol(_ name: String) -> UIImage? {
    UIImage(
      systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .medium))
  }
}

/// The editor's faces at the reader's text size.
struct ComposerEditorFonts: Equatable {
  let text: UIFont
  let chip: UIFont
  let lineHeight: CGFloat
  /// The line's extra height goes above the text; this puts half of it below.
  var lift: CGFloat { (lineHeight - text.lineHeight) / 2 }

  /// The Expo composer's 14 on 22.75, as the desktop's.
  init(scale: CGFloat) {
    RycoFonts.register()
    let size = 14 * scale
    text = UIFont(name: "DMSans-Regular", size: size) ?? .systemFont(ofSize: size)
    chip =
      UIFont(name: "DMSans-Medium", size: max(12, size - 2))
      ?? .systemFont(ofSize: max(12, size - 2), weight: .medium)
    lineHeight = 22.75 * scale
  }

  var attributes: [NSAttributedString.Key: Any] {
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = lineHeight
    paragraph.maximumLineHeight = lineHeight
    return [
      .font: text, .foregroundColor: RycoColorToken.foreground.platformColor,
      .paragraphStyle: paragraph,
      .baselineOffset: lift,
    ]
  }
}
