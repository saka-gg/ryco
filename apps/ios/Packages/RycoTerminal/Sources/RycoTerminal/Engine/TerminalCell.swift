/// A color as a program asked for it; the palette says what it looks like.
public enum TerminalColor: Hashable, Sendable {
  case standard
  /// 0...255; the first 16 are the theme's.
  case indexed(UInt8)
  case rgb(UInt8, UInt8, UInt8)
}

/// How a character looks, apart from its colors.
public struct TerminalStyle: OptionSet, Hashable, Sendable {
  public let rawValue: UInt16
  public init(rawValue: UInt16) { self.rawValue = rawValue }

  public static let bold = Self(rawValue: 1 << 0)
  public static let dim = Self(rawValue: 1 << 1)
  public static let italic = Self(rawValue: 1 << 2)
  public static let inverse = Self(rawValue: 1 << 3)
  public static let invisible = Self(rawValue: 1 << 4)
  public static let strikethrough = Self(rawValue: 1 << 5)
  public static let overline = Self(rawValue: 1 << 6)
}

public enum TerminalUnderline: UInt8, Sendable {
  case none, single, double, curly, dotted, dashed
}

/// The colors and marks a program writes with. The bits are xterm.js's, which its recorded
/// screens in the tests are compared with.
struct Attributes: Equatable, Sendable {
  var foreground: UInt32 = 0
  var background: UInt32 = 0
  /// The underline's color in the low 26 bits, its kind above.
  var underline: UInt32 = 0

  static let colorKind: UInt32 = 0x300_0000
  static let palette16: UInt32 = 0x100_0000
  static let palette256: UInt32 = 0x200_0000
  static let rgb: UInt32 = 0x300_0000
  static let colorValue: UInt32 = 0xFF_FFFF
  static let colorBits: UInt32 = colorKind | colorValue
  static let underlineKindShift: UInt32 = 26

  enum Foreground {
    static let inverse: UInt32 = 0x400_0000
    static let bold: UInt32 = 0x800_0000
    static let underline: UInt32 = 0x1000_0000
    static let blink: UInt32 = 0x2000_0000
    static let invisible: UInt32 = 0x4000_0000
    static let strikethrough: UInt32 = 0x8000_0000
  }

  enum Background {
    static let italic: UInt32 = 0x400_0000
    static let dim: UInt32 = 0x800_0000
    static let protected: UInt32 = 0x2000_0000
    static let overline: UInt32 = 0x4000_0000
  }

  /// What an erased cell keeps: the background's color.
  var erasing: Attributes { Attributes(background: background & Self.colorBits) }

  static func color(_ bits: UInt32) -> TerminalColor {
    switch bits & colorKind {
    case 0: .standard
    case rgb: .rgb(UInt8(bits >> 16 & 0xFF), UInt8(bits >> 8 & 0xFF), UInt8(bits & 0xFF))
    default: .indexed(UInt8(bits & 0xFF))
    }
  }
}

/// One column of a line. A wide character takes two: the second is empty and has no width.
struct Cell: Equatable, Sendable {
  /// The code point, whether the line holds more than that for it, and the width.
  var content: UInt32
  var attributes: Attributes

  static let codePoint: UInt32 = 0x1F_FFFF
  static let isCombined: UInt32 = 0x20_0000
  static let hasContent: UInt32 = codePoint | isCombined
  static let widthShift: UInt32 = 22

  init(_ codePoint: UInt32, width: UInt32, _ attributes: Attributes) {
    content = codePoint | width << Self.widthShift
    self.attributes = attributes
  }

  static func blank(_ attributes: Attributes = Attributes()) -> Cell {
    Cell(0, width: 1, attributes)
  }

  var width: Int { Int(content >> Self.widthShift) }
  var hasContent: Bool { content & Self.hasContent != 0 }
  var isCombined: Bool { content & Self.isCombined != 0 }
  var isProtected: Bool { attributes.background & Attributes.Background.protected != 0 }

  var style: TerminalStyle {
    var style: TerminalStyle = []
    let (front, back) = (attributes.foreground, attributes.background)
    if front & Attributes.Foreground.bold != 0 { style.insert(.bold) }
    if front & Attributes.Foreground.inverse != 0 { style.insert(.inverse) }
    if front & Attributes.Foreground.invisible != 0 { style.insert(.invisible) }
    if front & Attributes.Foreground.strikethrough != 0 { style.insert(.strikethrough) }
    if back & Attributes.Background.italic != 0 { style.insert(.italic) }
    if back & Attributes.Background.dim != 0 { style.insert(.dim) }
    if back & Attributes.Background.overline != 0 { style.insert(.overline) }
    return style
  }

  var underline: TerminalUnderline {
    guard attributes.foreground & Attributes.Foreground.underline != 0 else { return .none }
    let kind = UInt8(truncatingIfNeeded: attributes.underline >> Attributes.underlineKindShift & 7)
    return kind == 0 ? .single : TerminalUnderline(rawValue: kind) ?? .single
  }
}
