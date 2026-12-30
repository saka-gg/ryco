import Foundation

/// A key that is not a character.
public enum TerminalKey: Hashable, Sendable {
  case up, down, left, right, home, end, pageUp, pageDown
  case enter, tab, backspace, deleteForward, escape
  /// F1 to F12.
  case function(Int)
}

public struct TerminalModifiers: OptionSet, Hashable, Sendable {
  public let rawValue: Int
  public init(rawValue: Int) { self.rawValue = rawValue }

  public static let shift = Self(rawValue: 1)
  public static let option = Self(rawValue: 2)
  public static let control = Self(rawValue: 4)
}

/// What a person does, in the bytes the program expects right now.
extension TerminalEmulator {
  private static let escape = "\u{1B}"

  public func input(_ key: TerminalKey, _ modifiers: TerminalModifiers = []) -> String {
    let escape = Self.escape
    let meta = modifiers.contains(.option) ? escape : ""
    switch key {
    case .up: return cursorKey("A", modifiers)
    case .down: return cursorKey("B", modifiers)
    case .right: return cursorKey("C", modifiers)
    case .left: return cursorKey("D", modifiers)
    case .home: return cursorKey("H", modifiers)
    case .end: return cursorKey("F", modifiers)
    case .pageUp: return numberedKey(5, modifiers)
    case .pageDown: return numberedKey(6, modifiers)
    case .deleteForward: return numberedKey(3, modifiers)
    case .enter: return meta + "\r"
    case .tab: return modifiers.contains(.shift) ? escape + "[Z" : "\t"
    case .backspace: return meta + (modifiers.contains(.control) ? "\u{8}" : "\u{7F}")
    case .escape: return meta + escape
    case .function(let number):
      guard (1...12).contains(number) else { return "" }
      if number <= 4 {
        let final = ["P", "Q", "R", "S"][number - 1]
        return modifiers.isEmpty
          ? "\(escape)O\(final)" : "\(escape)[1;\(modifiers.rawValue + 1)\(final)"
      }
      return numberedKey([15, 17, 18, 19, 20, 21, 23, 24][number - 5], modifiers)
    }
  }

  private func cursorKey(_ final: String, _ modifiers: TerminalModifiers) -> String {
    if !modifiers.isEmpty { return "\(Self.escape)[1;\(modifiers.rawValue + 1)\(final)" }
    return Self.escape + (modes.applicationCursorKeys ? "O" : "[") + final
  }

  private func numberedKey(_ number: Int, _ modifiers: TerminalModifiers) -> String {
    let suffix = modifiers.isEmpty ? "" : ";\(modifiers.rawValue + 1)"
    return "\(Self.escape)[\(number)\(suffix)~"
  }

  /// Typed text with the modifiers held for it: Control makes its first character a control
  /// character, as far as there is one, and Option puts an escape before it.
  public static func input(_ text: String, _ modifiers: TerminalModifiers) -> String {
    var text = text.replacingOccurrences(of: "\n", with: "\r")
    if modifiers.contains(.control), let first = text.first, let code = controlCode(first) {
      text = String(Character(code)) + text.dropFirst()
    }
    return (modifiers.contains(.option) && !text.isEmpty ? escape : "") + text
  }

  private static func controlCode(_ character: Character) -> Unicode.Scalar? {
    guard let value = character.uppercased().unicodeScalars.first?.value else { return nil }
    switch value {
    case 0x40...0x5F: return Unicode.Scalar(value & 0x1F)
    case 0x20: return Unicode.Scalar(0)
    // What a keyboard sends for Control and these.
    case 0x2D, 0x2F: return Unicode.Scalar(0x1F)
    case 0x3F: return Unicode.Scalar(0x7F)
    default: return nil
    }
  }

  /// What the program hears when its screen gets and loses the keyboard, if it asked.
  public func input(focused: Bool) -> String {
    modes.sendsFocus ? Self.escape + (focused ? "[I" : "[O") : ""
  }

  /// Whether a finger moves the program instead of the history: it takes the wheel, or it has a
  /// screen of its own, which has no history.
  public var scrollsItself: Bool { takesWheel || isAlternate }

  private var takesWheel: Bool { mouseProtocol != .none && mouseProtocol != .x10 }

  /// Turning the wheel over a place on the screen by some rows, down when positive.
  public func input(scrolling amount: Int, column: Int, row: Int) -> String {
    guard amount != 0, scrollsItself else { return "" }
    let isDown = amount > 0
    let one: String
    if takesWheel {
      let button = isDown ? 65 : 64
      let column = min(max(column, 0), columns - 1) + 1
      let row = min(max(row, 0), rows - 1) + 1
      switch mouseEncoding {
      case .sgr: one = "\(Self.escape)[<\(button);\(column);\(row)M"
      // Points on the screen are not known here; the program gets the cells.
      case .sgrPixels: one = "\(Self.escape)[<\(button);\(column);\(row)M"
      case .standard:
        // Over 95 this form takes more than one byte in UTF-8, which the program would misread.
        guard column <= 95, row <= 95 else { return "" }
        one = Self.escape + "[M" + [button, column, row].map { code in
          String(UnicodeScalar(UInt8(code + 32)))
        }.joined()
      }
    } else {
      one = cursorKey(isDown ? "B" : "A", [])
    }
    return String(repeating: one, count: min(abs(amount), 50))
  }
}
