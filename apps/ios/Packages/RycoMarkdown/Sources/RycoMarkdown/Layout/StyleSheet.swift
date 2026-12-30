import Foundation
import RycoDesign
import SwiftUI
import os

/// The fonts, colors and measures of one text size, shared by every document that uses it.
///
/// `@unchecked Sendable`: everything but the caches is immutable, and a lock guards those.
final class StyleSheet: @unchecked Sendable {
  typealias Attributes = [NSAttributedString.Key: Any]

  let typography: RycoTypography
  /// Whether long lines of code are broken at the block's width.
  let wrapsCode: Bool
  /// The factor text has grown by, for measures that hold text.
  let scale: CGFloat
  let codeLineHeight: CGFloat
  let codeFont: PlatformFont
  let codeColor = RycoColorToken.mdCodeText.sharedColor
  let codeParagraph: NSParagraphStyle
  let labelAttributes: Attributes

  private let sizes: RycoMarkdownSizes
  private let caches = OSAllocatedUnfairLock(uncheckedState: Caches())

  private struct Caches {
    var fonts: [FontKey: PlatformFont] = [:]
    var paragraphs: [ParagraphKey: NSParagraphStyle] = [:]
    var markerWidths: [String: CGFloat] = [:]
    var code: [CodeStyle: Attributes] = [:]
    var images: [Run.Icon: PlatformImage] = [:]
  }

  private struct FontKey: Hashable {
    var size: CGFloat
    var isMono: Bool
    var isBold: Bool
    var isItalic: Bool
  }

  private struct ParagraphKey: Hashable {
    var lineHeight: CGFloat
    var spacing: CGFloat
    var first: CGFloat
    var head: CGFloat
  }

  private struct Key: Hashable {
    var typography: RycoTypography
    var wrapsCode: Bool
  }

  private static let shared = OSAllocatedUnfairLock<[Key: StyleSheet]>(
    uncheckedState: [:])

  static func of(_ typography: RycoTypography, wrapsCode: Bool = false) -> StyleSheet {
    let key = Key(typography: typography, wrapsCode: wrapsCode)
    return shared.withLock { sheets in
      if let sheet = sheets[key] { return sheet }
      // The reader changes text sizes rarely; old sheets are only worth keeping for a moment.
      if sheets.count > 4 { sheets.removeAll() }
      let sheet = StyleSheet(typography, wrapsCode: wrapsCode)
      sheets[key] = sheet
      return sheet
    }
  }

  private init(_ typography: RycoTypography, wrapsCode: Bool) {
    RycoFonts.register()
    self.typography = typography
    self.wrapsCode = wrapsCode
    sizes = typography.markdown
    let dynamicType = typography.fontSize(.body) / typography.baseFontSize(.body)
    self.dynamicType = dynamicType
    scale = typography.fontSize(.body) / RycoTypography.defaultBaseSize
    codeFont = .monospacedSystemFont(ofSize: sizes.codeBlock * dynamicType, weight: .regular)
    codeLineHeight = (sizes.codeBlockLineHeight * dynamicType).rounded()
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = codeLineHeight
    paragraph.maximumLineHeight = codeLineHeight
    paragraph.lineBreakMode = wrapsCode ? .byWordWrapping : .byClipping
    paragraph.defaultTabInterval = codeFont.pointSize * 0.6 * 4
    paragraph.tabStops = []
    codeParagraph = paragraph
    labelAttributes = [
      .font: codeFont, .foregroundColor: RycoColorToken.foregroundMuted.sharedColor,
    ]
  }

  private let dynamicType: CGFloat

  // MARK: Prose

  func fontSize(_ kind: Paragraph.Kind) -> CGFloat {
    switch kind {
    case .body: sizes.body * dynamicType
    case .heading(let level): sizes.headings[min(max(level, 1), 6) - 1] * dynamicType
    case .caption: 12 * scale
    }
  }

  func lineHeight(_ kind: Paragraph.Kind) -> CGFloat {
    switch kind {
    case .body: (sizes.bodyLineHeight * dynamicType).rounded()
    case .heading:
      max(fontSize(kind) + 6 * dynamicType, (sizes.bodyLineHeight + 2) * dynamicType).rounded()
    case .caption: (16 * scale).rounded()
    }
  }

  func font(_ kind: Paragraph.Kind, _ traits: Run.Traits = []) -> PlatformFont {
    var size = fontSize(kind)
    if traits.contains(.code), kind == .body { size = max(12, size - 2 * dynamicType) }
    let isHeading = if case .heading = kind { true } else { false }
    let key = FontKey(
      size: size, isMono: traits.contains(.code), isBold: traits.contains(.bold) || isHeading,
      isItalic: traits.contains(.italic))
    return caches.withLockUnchecked { caches in
      if let font = caches.fonts[key] { return font }
      var font: PlatformFont
      if key.isMono {
        font = .monospacedSystemFont(ofSize: size, weight: key.isBold ? .bold : .regular)
      } else {
        font =
          PlatformFont(name: key.isBold ? "DMSans-Bold" : "DMSans-Regular", size: size)
          ?? .systemFont(ofSize: size, weight: key.isBold ? .bold : .regular)
      }
      if key.isItalic { font = font.italic }
      caches.fonts[key] = font
      return font
    }
  }

  func paragraphStyle(
    _ kind: Paragraph.Kind, spacing: CGFloat, first: CGFloat, head: CGFloat
  ) -> NSParagraphStyle {
    let key = ParagraphKey(lineHeight: lineHeight(kind), spacing: spacing, first: first, head: head)
    return caches.withLockUnchecked { caches in
      if let style = caches.paragraphs[key] { return style }
      let style = NSMutableParagraphStyle()
      style.minimumLineHeight = key.lineHeight
      style.maximumLineHeight = key.lineHeight
      style.paragraphSpacingBefore = spacing
      style.firstLineHeadIndent = first
      style.headIndent = head
      style.tabStops = first < head ? [NSTextTab(textAlignment: .left, location: head)] : []
      style.defaultTabInterval = 28
      // At the accessibility sizes a word can be wider than the screen. Without this it would break
      // anywhere, and with more of it words that fit on a line of their own would break too.
      if dynamicType > 1.5 { style.hyphenationFactor = 0.25 }
      let result = style.copy() as! NSParagraphStyle
      caches.paragraphs[key] = result
      return result
    }
  }

  /// Where the baseline is in a line, with the text in the line's middle.
  func baseline(_ kind: Paragraph.Kind) -> CGFloat {
    Self.baseline(font(kind), lineHeight(kind))
  }

  private static func baseline(_ font: PlatformFont, _ lineHeight: CGFloat) -> CGFloat {
    (lineHeight - font.ascender + font.descender) / 2 + font.ascender
  }

  func markerWidth(_ marker: String) -> CGFloat {
    let font = font(.body)
    return caches.withLockUnchecked { caches in
      if let width = caches.markerWidths[marker] { return width }
      let width = NSAttributedString(string: marker, attributes: [.font: font]).size().width
      caches.markerWidths[marker] = width
      return width
    }
  }

  // MARK: Code

  /// The attributes of code in one highlight style; nil is code without a highlight.
  func codeAttributes(_ style: CodeStyle?) -> Attributes {
    guard let style else { return Self.code(codeFont, codeParagraph, codeColor, codeBaseline) }
    return caches.withLockUnchecked { caches in
      if let attributes = caches.code[style] { return attributes }
      // Fonts cannot follow the appearance, so the traits are those both themes agree on.
      let traits = style.lightTraits.intersection(style.darkTraits)
      var font = codeFont
      if traits.contains(.bold) {
        font = .monospacedSystemFont(ofSize: font.pointSize, weight: .bold)
      }
      if traits.contains(.italic) { font = font.italic }
      var attributes = Self.code(
        font, codeParagraph, .dynamic(light: style.light, dark: style.dark), codeBaseline)
      if traits.contains(.underline) {
        attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      if traits.contains(.strikethrough) {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
      }
      caches.code[style] = attributes
      return attributes
    }
  }

  private var codeBaseline: CGFloat { Self.baseline(codeFont, codeLineHeight) }

  private static func code(
    _ font: PlatformFont, _ paragraph: NSParagraphStyle, _ color: RycoPlatformColor,
    _ baseline: CGFloat
  ) -> Attributes {
    [
      .font: font, .paragraphStyle: paragraph, .foregroundColor: color, .lineBaseline: baseline,
    ]
  }

  // MARK: Icons

  func image(_ icon: Run.Icon) -> PlatformImage? {
    caches.withLockUnchecked { caches in
      if let image = caches.images[icon] { return image }
      let image = Self.load(icon, size: fontSize(.body))
      caches.images[icon] = image
      return image
    }
  }

  private static func load(_ icon: Run.Icon, size: CGFloat) -> PlatformImage? {
    switch icon {
    case .file(let name):
      guard
        let url = Bundle.module.url(
          forResource: "pierre_\(name)", withExtension: "png", subdirectory: "FileIcons")
      else { return nil }
      return PlatformImage(contentsOfFile: url.path)
    case .skill:
      let color = RycoColorToken.inlineSkillForeground.sharedColor
      #if canImport(UIKit)
        return UIImage(
          systemName: "cube", withConfiguration: UIImage.SymbolConfiguration(pointSize: size)
        )?.withTintColor(color, renderingMode: .alwaysOriginal)
      #else
        return NSImage(systemSymbolName: "cube", accessibilityDescription: nil)?
          .withSymbolConfiguration(
            .init(pointSize: size, weight: .regular).applying(.init(paletteColors: [color])))
      #endif
    }
  }
}
