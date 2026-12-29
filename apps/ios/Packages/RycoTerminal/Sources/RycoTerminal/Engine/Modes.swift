/// What a program switches on and off, and what it asks about that.
extension TerminalEmulator {
  mutating func setModes(_ parameters: Parameters, _ isOn: Bool) {
    for mode in parameters.values {
      if mode == 4 { modes.insert = isOn }
      if mode == 20 { convertsLineFeed = isOn }
    }
  }

  mutating func setPrivateMode(_ mode: Int) {
    switch mode {
    case 1: modes.applicationCursorKeys = true
    case 2: for level in 0..<4 { setCharset(level, nil) }
    case 6:
      modes.origin = true
      setCursor(0, 0)
    case 7: modes.wraparound = true
    case 9: mouseProtocol = .x10
    case 12: blinks = true
    case 25: isCursorVisible = true
    case 45: modes.reverseWraparound = true
    case 66: modes.applicationKeypad = true
    case 1000: mouseProtocol = .vt200
    case 1002: mouseProtocol = .drag
    case 1003: mouseProtocol = .any
    case 1004: modes.sendsFocus = true
    case 1006: mouseEncoding = .sgr
    case 1016: mouseEncoding = .sgrPixels
    case 1048: saveCursor()
    case 1049:
      saveCursor()
      showAlternate()
    case 47, 1047: showAlternate()
    case 2004: modes.bracketedPaste = true
    case 2026: modes.isHoldingFrame = true
    default: break
    }
  }

  mutating func resetPrivateMode(_ mode: Int) {
    switch mode {
    case 1: modes.applicationCursorKeys = false
    case 6:
      modes.origin = false
      setCursor(0, 0)
    case 7: modes.wraparound = false
    case 9, 1000, 1002, 1003: mouseProtocol = .none
    case 12: blinks = false
    case 25: isCursorVisible = false
    case 45: modes.reverseWraparound = false
    case 66: modes.applicationKeypad = false
    case 1004: modes.sendsFocus = false
    case 1006, 1016: mouseEncoding = .standard
    case 1048: restoreCursor()
    case 1049:
      showNormal()
      restoreCursor()
    case 47, 1047: showNormal()
    case 2004: modes.bracketedPaste = false
    case 2026: modes.isHoldingFrame = false
    default: break
    }
  }

  private mutating func showAlternate() {
    guard !isAlternate else { return }
    alternate.fill(attributes.erasing)
    alternate.x = normal.x
    alternate.y = normal.y
    isAlternate = true
  }

  private mutating func showNormal() {
    guard isAlternate else { return }
    normal.x = alternate.x
    normal.y = alternate.y
    alternate.clear()
    isAlternate = false
  }

  mutating func reportMode(_ mode: Int) {
    let value =
      switch mode {
      case 2: 4
      case 4: modes.insert ? 1 : 2
      case 12: 3
      case 20: convertsLineFeed ? 1 : 2
      default: 0
      }
    reply("[\(mode);\(value)$y")
  }

  mutating func reportPrivateMode(_ mode: Int) {
    let isOn: Bool? =
      switch mode {
      case 1: modes.applicationCursorKeys
      case 6: modes.origin
      case 7: modes.wraparound
      case 9: mouseProtocol == .x10
      case 12: blinks
      case 25: isCursorVisible
      case 45: modes.reverseWraparound
      case 66: modes.applicationKeypad
      case 1000: mouseProtocol == .vt200
      case 1002: mouseProtocol == .drag
      case 1003: mouseProtocol == .any
      case 1004: modes.sendsFocus
      case 1006: mouseEncoding == .sgr
      case 1016: mouseEncoding == .sgrPixels
      case 1048: true
      case 47, 1047, 1049: isAlternate
      case 2004: modes.bracketedPaste
      case 2026: modes.isHoldingFrame
      default: nil
      }
    let value =
      switch mode {
      case 8: 3
      case 67, 1005, 1015: 4
      default: isOn.map { $0 ? 1 : 2 } ?? 0
      }
    reply("[?\(mode);\(value)$y")
  }

  mutating func reportStatus(_ request: String) {
    let answer =
      switch request {
      case "\"q":
        "P1$r\(attributes.background & Attributes.Background.protected != 0 ? 1 : 0)\"q"
      case "\"p": "P1$r61;1\"p"
      case "r": "P1$r\(buffer.scrollTop + 1);\(buffer.scrollBottom + 1)r"
      case "m": "P1$r0m"
      case " q": "P1$r\(blinks ? 1 : 2) q"
      default: "P0$r"
      }
    reply(answer + "\u{1B}\\")
  }
}
