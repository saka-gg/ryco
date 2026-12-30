/// A color on the screen.
public struct TerminalRGB: Hashable, Sendable {
  public var red: UInt8
  public var green: UInt8
  public var blue: UInt8

  public init(_ red: UInt8, _ green: UInt8, _ blue: UInt8) {
    self.red = red
    self.green = green
    self.blue = blue
  }

  /// `#rrggbb`, as the core writes its colors.
  public init?(hex: String) {
    guard hex.hasPrefix("#"), hex.utf8.count == 7, let value = UInt32(hex.dropFirst(), radix: 16)
    else { return nil }
    self.init(
      UInt8(value >> 16 & 0xFF), UInt8(value >> 8 & 0xFF), UInt8(value & 0xFF))
  }

  /// What a program names a color with: `rgb:12/34/56` or `#123456`, in one to four digits each.
  init?(specification: Substring) {
    let text = specification.lowercased()
    let parts: [Substring]
    let isHash = text.hasPrefix("#")
    if isHash {
      let digits = text.dropFirst()
      guard [3, 6, 9, 12].contains(digits.utf8.count), digits.utf8.count == digits.count else {
        return nil
      }
      let size = digits.count / 3
      parts = (0..<3).map { digits.dropFirst(size * $0).prefix(size) }
    } else {
      guard text.hasPrefix("rgb:") else { return nil }
      parts = text.dropFirst(4).split(separator: "/", omittingEmptySubsequences: false)
    }
    guard parts.count == 3, let size = parts.first?.count, (1...4).contains(size),
      parts.allSatisfy({ $0.count == size && $0.allSatisfy(\.isHexDigit) })
    else { return nil }
    let values = parts.compactMap { UInt32($0, radix: 16) }
    guard values.count == 3 else { return nil }
    let channels = values.map { value -> UInt8 in
      if isHash {
        return UInt8([value << 4, value, value >> 4, value >> 8][size - 1])
      }
      let largest = Double(UInt32(1) << UInt32(4 * size) - 1)
      return UInt8((Double(value) / largest * 255).rounded())
    }
    self.init(channels[0], channels[1], channels[2])
  }

  /// The form a program reads a color back in.
  var specification: String {
    func pair(_ value: UInt8) -> String {
      let digits = String(value, radix: 16)
      let two = digits.count < 2 ? "0" + digits : digits
      return two + two
    }
    return "rgb:\(pair(red))/\(pair(green))/\(pair(blue))"
  }
}

/// The colors a screen is drawn with: the theme's, and what a program put in their place.
public struct TerminalPalette: Hashable, Sendable {
  public enum Slot: Hashable, Sendable {
    case indexed(UInt8)
    case foreground, background, cursor
  }

  public let foreground: TerminalRGB
  public let background: TerminalRGB
  public let cursor: TerminalRGB
  /// The first 16.
  public let ansi: [TerminalRGB]
  private(set) var changes: [Slot: TerminalRGB] = [:]

  public init(
    foreground: TerminalRGB, background: TerminalRGB, cursor: TerminalRGB, ansi: [TerminalRGB]
  ) {
    precondition(ansi.count == 16)
    self.foreground = foreground
    self.background = background
    self.cursor = cursor
    self.ansi = ansi
  }

  public subscript(slot: Slot) -> TerminalRGB {
    if !changes.isEmpty, let change = changes[slot] { return change }
    switch slot {
    case .foreground: return foreground
    case .background: return background
    case .cursor: return cursor
    case .indexed(let index):
      if index < 16 { return ansi[Int(index)] }
      if index < 232 {
        let index = index - 16
        func level(_ step: UInt8) -> UInt8 { step == 0 ? 0 : step * 40 + 55 }
        return TerminalRGB(level(index / 36), level(index / 6 % 6), level(index % 6))
      }
      let gray = 8 + (index - 232) * 10
      return TerminalRGB(gray, gray, gray)
    }
  }

  mutating func change(_ slot: Slot, to color: TerminalRGB) { changes[slot] = color }
  mutating func restore(_ slot: Slot) { changes[slot] = nil }
  mutating func restoreIndexed() {
    changes = changes.filter { if case .indexed = $0.key { false } else { true } }
  }
}
