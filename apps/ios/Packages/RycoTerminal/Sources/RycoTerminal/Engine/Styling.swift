extension TerminalEmulator {
  /// `CSI m`: colors and marks for what comes next.
  mutating func style(_ parameters: Parameters) {
    typealias Front = Attributes.Foreground
    typealias Back = Attributes.Background
    var index = 0
    while index < parameters.count {
      let value = parameters.values[index]
      switch value {
      case 0: attributes = Attributes()
      case 1: attributes.foreground |= Front.bold
      case 2: attributes.background |= Back.dim
      case 3: attributes.background |= Back.italic
      case 4: underline(parameters.sub(index).first ?? 1)
      case 5: attributes.foreground |= Front.blink
      case 7: attributes.foreground |= Front.inverse
      case 8: attributes.foreground |= Front.invisible
      case 9: attributes.foreground |= Front.strikethrough
      case 21: underline(2)
      case 22:
        attributes.foreground &= ~Front.bold
        attributes.background &= ~Back.dim
      case 23: attributes.background &= ~Back.italic
      case 24: underline(0)
      case 25: attributes.foreground &= ~Front.blink
      case 27: attributes.foreground &= ~Front.inverse
      case 28: attributes.foreground &= ~Front.invisible
      case 29: attributes.foreground &= ~Front.strikethrough
      case 30...37: Self.setBasic(&attributes.foreground, value - 30)
      case 39: attributes.foreground &= ~Attributes.colorBits
      case 40...47: Self.setBasic(&attributes.background, value - 40)
      case 49: attributes.background &= ~Attributes.colorBits
      case 53: attributes.background |= Back.overline
      case 55: attributes.background &= ~Back.overline
      case 59: attributes.underline &= ~Attributes.colorBits
      case 90...97: Self.setBasic(&attributes.foreground, value - 90 + 8)
      case 100...107: Self.setBasic(&attributes.background, value - 100 + 8)
      case 38, 48, 58: index += extendedColor(parameters, at: index)
      default: break
      }
      index += 1
    }
  }

  private static func setBasic(_ color: inout UInt32, _ index: Int) {
    color = color & ~Attributes.colorBits | Attributes.palette16 | UInt32(index)
  }

  private mutating func underline(_ kind: Int) {
    let kind = (0...5).contains(kind) ? kind : 1
    attributes.underline =
      attributes.underline & Attributes.colorBits
      | UInt32(kind) << Attributes.underlineKindShift
    if kind == 0 {
      attributes.foreground &= ~Attributes.Foreground.underline
    } else {
      attributes.foreground |= Attributes.Foreground.underline
    }
  }

  /// `38;2;r;g;b`, `38;5;n` and the forms with colons, with or without a color space. Says how
  /// many more numbers it used.
  private mutating func extendedColor(_ parameters: Parameters, at position: Int) -> Int {
    // What is set, how, the color space, and up to three values.
    var parts = [0, 0, -1, 0, 0, 0]
    var space = 0
    var advance = 0
    repeat {
      parts[advance + space] = parameters.values[position + advance]
      if parameters.hasSub(position + advance) {
        for (index, value) in parameters.sub(position + advance).enumerated() {
          if parts[1] == 5 { space = 1 }
          guard advance + index + 1 + space < parts.count else { break }
          parts[advance + index + 1 + space] = value
        }
        break
      }
      if parts[1] == 5, advance + space >= 2 { break }
      if parts[1] == 2, advance + space >= 5 { break }
      if parts[1] != 0 { space = 1 }
      advance += 1
    } while advance + position < parameters.count && advance + space < parts.count

    let values = parts[3...].map { UInt32(truncatingIfNeeded: max(0, $0)) & 0xFF }
    let color: UInt32
    switch parts[1] {
    case 2: color = Attributes.rgb | values[0] << 16 | values[1] << 8 | values[2]
    case 5: color = Attributes.palette256 | values[0]
    default: return advance
    }
    switch parts[0] {
    case 38: attributes.foreground = attributes.foreground & ~Attributes.colorBits | color
    case 48: attributes.background = attributes.background & ~Attributes.colorBits | color
    default: attributes.underline = attributes.underline & ~Attributes.colorBits | color
    }
    return advance
  }

  /// `OSC`: the title and the colors. Links are read and left out.
  mutating func command(_ text: String) {
    let end = text.firstIndex(of: ";") ?? text.endIndex
    guard let command = Int(text[..<end]), text[..<end].allSatisfy(\.isNumber) else { return }
    let data = end < text.endIndex ? text[text.index(after: end)...] : ""
    switch command {
    case 0, 2: title = String(data)
    case 4: indexedColors(data)
    case 10: colors(data, [.foreground, .background, .cursor])
    case 11: colors(data, [.background, .cursor])
    case 12: colors(data, [.cursor])
    case 104:
      if data.isEmpty { palette.restoreIndexed() }
      for slot in data.split(separator: ";").compactMap({ UInt8($0) }) {
        palette.restore(.indexed(slot))
      }
    case 110: palette.restore(.foreground)
    case 111: palette.restore(.background)
    case 112: palette.restore(.cursor)
    default: break
    }
  }

  private mutating func indexedColors(_ data: Substring) {
    let parts = data.split(separator: ";", omittingEmptySubsequences: false)
    for index in stride(from: 0, to: parts.count - 1, by: 2) {
      guard let slot = UInt8(parts[index]) else { continue }
      color(parts[index + 1], .indexed(slot), named: "4;\(slot)")
    }
  }

  private mutating func colors(_ data: Substring, _ slots: [TerminalPalette.Slot]) {
    let parts = data.split(separator: ";", omittingEmptySubsequences: false)
    for (part, slot) in zip(parts, slots) {
      let name =
        switch slot {
        case .foreground: "10"
        case .background: "11"
        default: "12"
        }
      color(part, slot, named: name)
    }
  }

  private mutating func color(
    _ specification: Substring, _ slot: TerminalPalette.Slot, named name: String
  ) {
    if specification == "?" {
      reply("]\(name);\(palette[slot].specification)\u{1B}\\")
    } else if let color = TerminalRGB(specification: specification) {
      palette.change(slot, to: color)
    }
  }
}
