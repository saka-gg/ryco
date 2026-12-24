import CoreText
import SwiftUI

/// The bundled DM Sans faces. They register themselves on first use; call ``register()`` only
/// before UIKit code asks for a face by name.
public enum RycoFonts {
  static let bundle = Bundle.module

  private static let registration: Void = {
    let files = ["DMSans_400Regular", "DMSans_500Medium", "DMSans_700Bold"]
    for file in files {
      guard
        let url = bundle.url(
          forResource: file, withExtension: "ttf", subdirectory: "Fonts")
      else {
        assertionFailure("\(file).ttf is missing from the package")
        continue
      }
      // False when the app already registered the face, which is fine.
      CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
  }()

  public static func register() { _ = registration }
}

extension Font {
  static func dmSans(_ weight: RycoFontWeight, size: CGFloat) -> Font {
    RycoFonts.register()
    return .custom(weight.fontName, fixedSize: size)
  }
}

extension View {
  /// Sets a text style: DM Sans at the reader's size, with the style's line height.
  ///
  ///     Text("Settings").rycoFont(.title, .bold)
  ///
  /// It is a modifier rather than a `Font`, because a `Font` can carry neither the reader's base
  /// size nor a line height.
  public func rycoFont(
    _ style: RycoTextStyle, _ weight: RycoFontWeight = .regular, leading: RycoLeading? = nil
  ) -> some View {
    modifier(RycoFontModifier(face: .sans(weight), size: .style(style), leading: leading))
  }

  /// SF Mono at a text style's size and line height.
  public func rycoMono(
    _ style: RycoTextStyle, _ weight: RycoFontWeight = .regular
  ) -> some View {
    modifier(RycoFontModifier(face: .mono(weight), size: .style(style), leading: nil))
  }

  /// DM Sans at a size outside the scale, for a component whose design fixes it. It follows
  /// Dynamic Type but not the reader's base size. Without a line height the font's own applies.
  public func rycoFont(
    size: CGFloat, lineHeight: CGFloat? = nil, _ weight: RycoFontWeight = .regular
  ) -> some View {
    modifier(
      RycoFontModifier(
        face: .sans(weight), size: .fixed(size, lineHeight: lineHeight), leading: nil))
  }
}

private struct RycoFontModifier: ViewModifier {
  enum Face {
    case sans(RycoFontWeight)
    case mono(RycoFontWeight)
  }

  enum Size {
    case style(RycoTextStyle)
    case fixed(CGFloat, lineHeight: CGFloat?)
  }

  @Environment(\.rycoTypography) private var typography
  let face: Face
  let size: Size
  let leading: RycoLeading?

  func body(content: Content) -> some View {
    let (fontSize, lineHeight) = resolved
    let (font, naturalLineHeight) = resolve(face, size: fontSize)
    let extra = lineHeight.map { $0 - naturalLineHeight } ?? 0
    // Half of a line's extra height sits above it and half below, on the first and last lines too.
    content
      .font(font)
      .lineSpacing(max(0, extra))
      .padding(.vertical, extra / 2)
  }

  private var resolved: (fontSize: CGFloat, lineHeight: CGFloat?) {
    switch size {
    case .style(let style):
      let fontSize = typography.fontSize(style)
      return (fontSize, leading.map { $0.rawValue * fontSize } ?? typography.lineHeight(style))
    case .fixed(let fontSize, let lineHeight):
      let scale = typography.dynamicTypeSize.rycoScale
      return (fontSize * scale, lineHeight.map { $0 * scale })
    }
  }

  private func resolve(_ face: Face, size: CGFloat) -> (Font, naturalLineHeight: CGFloat) {
    switch face {
    case .sans(let weight):
      (.dmSans(weight, size: size), RycoFontMetrics.dmSansLineHeight(size))
    case .mono(let weight):
      (
        .system(size: size, weight: weight.systemWeight, design: .monospaced),
        RycoFontMetrics.monoLineHeight(size)
      )
    }
  }
}

/// The fonts' own line heights. SwiftUI rounds the ascent and the descent to whole points,
/// and SF Mono's descent up below 24 pt (measured for 7 to 60 pt).
enum RycoFontMetrics {
  static func dmSansLineHeight(_ size: CGFloat) -> CGFloat {
    (0.992 * size).rounded() + (0.31 * size).rounded()
  }

  static func monoLineHeight(_ size: CGFloat) -> CGFloat {
    (0.9668 * size).rounded() + (0.2109 * size).rounded(size < 24 ? .up : .toNearestOrAwayFromZero)
  }
}
