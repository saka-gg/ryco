import SwiftUI

/// The type scale. Sizes are for the default base size of 16.
public enum RycoTextStyle: String, CaseIterable, Sendable {
  /// 11/14, `text-3xs`
  case micro
  /// 12/16, `text-2xs`
  case caption
  /// 13/17, `text-xs`
  case label
  /// 14/19, `text-sm`
  case footnote
  /// 16/23, `text-base`
  case body
  /// 18/23, `text-lg`
  case headline
  /// 21/28, `text-xl`
  case title
  /// 26/32, `text-2xl`
  case largeTitle
  /// 30/36, `text-3xl`
  case display

  public var fontSize: CGFloat {
    switch self {
    case .micro: 11
    case .caption: 12
    case .label: 13
    case .footnote: 14
    case .body: 16
    case .headline: 18
    case .title: 21
    case .largeTitle: 26
    case .display: 30
    }
  }

  public var lineHeight: CGFloat {
    switch self {
    case .micro: 14
    case .caption: 16
    case .label: 17
    case .footnote: 19
    case .body: 23
    case .headline: 23
    case .title: 28
    case .largeTitle: 32
    case .display: 36
    }
  }

  /// How far Dynamic Type may enlarge the style. Reading sizes grow without a limit; headings,
  /// which start large, stop earlier, as Apple's own title styles do, but stay above body text.
  var maximumDynamicTypeScale: CGFloat {
    switch self {
    case .micro, .caption, .label, .footnote, .body: .infinity
    case .headline: 3.3
    case .title: 2.9
    case .largeTitle: 2.4
    case .display: 2.1
    }
  }
}

/// The weights Ryco ships. DM Sans has no other faces in the app.
public enum RycoFontWeight: String, CaseIterable, Sendable {
  case regular
  case medium
  case bold

  var fontName: String {
    switch self {
    case .regular: "DMSans-Regular"
    case .medium: "DMSans-Medium"
    case .bold: "DMSans-Bold"
    }
  }

  var systemWeight: Font.Weight {
    switch self {
    case .regular: .regular
    case .medium: .medium
    case .bold: .bold
    }
  }
}

/// Line heights as a multiple of the font size, for text that asks for more air than its style.
public enum RycoLeading: CGFloat, Sendable {
  /// `leading-snug`
  case snug = 1.375
  /// `leading-normal`
  case normal = 1.5
  /// `leading-relaxed`
  case relaxed = 1.625
}

/// The reader's text sizes. Set it once at the root with
/// `rycoRoot(typography:)`; `@Environment(\.rycoTypography)` returns it with the current Dynamic
/// Type size applied.
public struct RycoTypography: Hashable, Sendable {
  public static let defaultBaseSize: CGFloat = 16
  public static let baseSizeRange: ClosedRange<CGFloat> = 11...22
  public static let defaultCodeSize: CGFloat = 12
  public static let codeSizeRange: ClosedRange<CGFloat> = 8...18
  public static let defaultTerminalSize: CGFloat = 10.5
  public static let terminalSizeRange: ClosedRange<CGFloat> = 6...14

  /// The size of body text, from 11 to 22; every other style scales with it.
  public let baseSize: CGFloat
  /// The size of code and diffs: the reader's own, else derived from the base size.
  public let codeSize: CGFloat
  /// The terminal's size: the reader's own, else derived from the base size.
  public let terminalSize: CGFloat
  /// The Dynamic Type size, filled in by the environment.
  public internal(set) var dynamicTypeSize: DynamicTypeSize = .large

  /// - Parameters:
  ///   - codeSize: nil follows the base size.
  ///   - terminalSize: nil follows the base size.
  public init(
    baseSize: CGFloat = defaultBaseSize, codeSize: CGFloat? = nil, terminalSize: CGFloat? = nil
  ) {
    let base = Self.normalized(baseSize, in: Self.baseSizeRange, default: Self.defaultBaseSize)
      .rounded()
    let scale = base / Self.defaultBaseSize
    self.baseSize = base
    self.codeSize = Self.normalized(
      codeSize ?? Self.defaultCodeSize * scale, in: Self.codeSizeRange,
      default: Self.defaultCodeSize
    ).rounded()
    self.terminalSize = Self.normalized(
      terminalSize ?? (Self.defaultTerminalSize * scale * 2).rounded() / 2,
      in: Self.terminalSizeRange, default: Self.defaultTerminalSize)
  }

  private static func normalized(
    _ value: CGFloat, in range: ClosedRange<CGFloat>, default fallback: CGFloat
  ) -> CGFloat {
    value.isFinite ? min(max(value, range.lowerBound), range.upperBound) : fallback
  }

  private var scale: CGFloat { baseSize / Self.defaultBaseSize }

  /// The style's size at this base size, before Dynamic Type.
  public func baseFontSize(_ style: RycoTextStyle) -> CGFloat {
    max(8, (style.fontSize * scale).rounded())
  }

  /// The style's line height at this base size, before Dynamic Type.
  public func baseLineHeight(_ style: RycoTextStyle) -> CGFloat {
    max(10, (style.lineHeight * scale).rounded())
  }

  /// The size on screen.
  public func fontSize(_ style: RycoTextStyle) -> CGFloat {
    baseFontSize(style) * dynamicTypeScale(style)
  }

  /// The line height on screen.
  public func lineHeight(_ style: RycoTextStyle) -> CGFloat {
    baseLineHeight(style) * dynamicTypeScale(style)
  }

  private func dynamicTypeScale(_ style: RycoTextStyle) -> CGFloat {
    min(dynamicTypeSize.rycoScale, style.maximumDynamicTypeScale)
  }

  /// The style as a `Font`, for attributed text and UIKit bridges. On a view use
  /// `.rycoFont(_:_:)`, which also sets the line height.
  public func font(_ style: RycoTextStyle, _ weight: RycoFontWeight = .regular) -> Font {
    .dmSans(weight, size: fontSize(style))
  }

  /// SF Mono at the style's size.
  public func monoFont(_ style: RycoTextStyle, _ weight: RycoFontWeight = .regular) -> Font {
    .system(size: fontSize(style), weight: weight.systemWeight, design: .monospaced)
  }

  /// SF Mono for code and diffs.
  public var codeFont: Font { .system(size: codeSize, design: .monospaced) }

  /// The geometry of dense, sideways-scrolling code.
  public var codeSurface: RycoCodeSurface { RycoCodeSurface(fontSize: codeSize) }

  /// The sizes of rendered markdown.
  public var markdown: RycoMarkdownSizes { RycoMarkdownSizes(baseSize: baseSize) }
}

/// The geometry of dense, sideways-scrolling code.
public struct RycoCodeSurface: Hashable, Sendable {
  public let fontSize: CGFloat
  public let lineNumberFontSize: CGFloat
  public let rowHeight: CGFloat
  public let gutterWidth: CGFloat = 46
  public let codePadding: CGFloat = 7
  public let textVerticalInset: CGFloat = 2

  init(fontSize: CGFloat) {
    let scale = fontSize / RycoTypography.defaultCodeSize
    self.fontSize = fontSize
    lineNumberFontSize = max(8, (11 * scale).rounded())
    rowHeight = max(14, (22 * scale).rounded())
  }
}

/// The sizes of rendered markdown.
public struct RycoMarkdownSizes: Hashable, Sendable {
  public let small: CGFloat
  public let body: CGFloat
  public let bodyLineHeight: CGFloat
  /// Levels 1 to 6.
  public let headings: [CGFloat]
  public let codeBlock: CGFloat
  public let codeBlockLineHeight: CGFloat

  init(baseSize: CGFloat) {
    func scaled(_ size: CGFloat, atLeast minimum: CGFloat) -> CGFloat {
      max(minimum, (size * baseSize / RycoTypography.defaultBaseSize).rounded())
    }
    small = scaled(14, atLeast: 10)
    body = baseSize
    bodyLineHeight = scaled(23, atLeast: 18)
    headings = [
      scaled(21, atLeast: 16), scaled(19, atLeast: 14), scaled(17, atLeast: 13),
      scaled(15, atLeast: 12), scaled(15, atLeast: 12), scaled(15, atLeast: 12),
    ]
    codeBlock = scaled(13, atLeast: 10)
    codeBlockLineHeight = codeBlock + 6
  }
}

extension DynamicTypeSize {
  /// The factors React Native applies, so text keeps the size it has in the old app.
  var rycoScale: CGFloat {
    switch self {
    case .xSmall: 0.823
    case .small: 0.882
    case .medium: 0.941
    case .large: 1
    case .xLarge: 1.118
    case .xxLarge: 1.235
    case .xxxLarge: 1.353
    case .accessibility1: 1.786
    case .accessibility2: 2.143
    case .accessibility3: 2.643
    case .accessibility4: 3.143
    case .accessibility5: 3.571
    @unknown default: 1
    }
  }
}

private struct RycoTypographyKey: EnvironmentKey {
  static let defaultValue = RycoTypography()
}

extension EnvironmentValues {
  /// The reader's text sizes. Reading it applies the current Dynamic Type size.
  public var rycoTypography: RycoTypography {
    get {
      var typography = self[RycoTypographyKey.self]
      typography.dynamicTypeSize = dynamicTypeSize
      return typography
    }
    set { self[RycoTypographyKey.self] = newValue }
  }
}

extension View {
  /// The defaults every screen starts from: the reader's text sizes, body text in the foreground
  /// color, and Ryco's accent as the tint. Apply it once, at the root of the scene. A sheet or a
  /// popover inherits it.
  public func rycoRoot(typography: RycoTypography = RycoTypography()) -> some View {
    modifier(RycoRootModifier())
      .environment(\.rycoTypography, typography)
  }
}

private struct RycoRootModifier: ViewModifier {
  @Environment(\.rycoTypography) private var typography

  func body(content: Content) -> some View {
    content
      .font(typography.font(.body))
      .foregroundStyle(.ryco.foreground)
      .tint(.ryco.accent)
  }
}
