/// What each control character and sequence does.
extension TerminalEmulator {
  mutating func execute(_ code: UInt32) {
    switch code {
    case 0x07: bells += 1
    case 0x08: backspace()
    case 0x09: if buffer.x < columns { buffer.x = buffer.nextTab(after: buffer.x) }
    case 0x0A, 0x0B, 0x0C: lineFeed()
    case 0x0D: buffer.x = 0
    case 0x0E: useLevel(1)
    case 0x0F: useLevel(0)
    case 0x84: index()
    case 0x85: nextLine()
    case 0x88: buffer.setTab(buffer.x, true)
    default: break
    }
  }

  mutating func escape(_ command: UInt32) {
    switch command {
    case 0x37: saveCursor()  // 7
    case 0x38: restoreCursor()  // 8
    case 0x44: index()  // D
    case 0x45: nextLine()  // E
    case 0x48: buffer.setTab(buffer.x, true)  // H
    case 0x4D: reverseIndex()  // M
    case 0x3D: modes.applicationKeypad = true  // =
    case 0x3E: modes.applicationKeypad = false  // >
    case 0x63: reset()  // c
    case 0x6E, 0x7D: useLevel(2)  // n }
    case 0x6F, 0x7C: useLevel(3)  // o |
    case 0x7E: useLevel(1)  // ~
    case 0x2540, 0x2547:  // % @, % G
      useLevel(0)
      setCharset(0, nil)
    case 0x2338: alignmentPattern()  // # 8
    default:
      // ( ) * + - . and the set's name, of one byte or two.
      for (prefix, level) in [
        (UInt32(0x28), 0), (0x29, 1), (0x2A, 2), (0x2B, 3), (0x2D, 1), (0x2E, 2),
      ] where command >> 8 == prefix && Charset.isKnown(command & 0xFF) {
        setCharset(level, Charset.table(command & 0xFF))
      }
    }
  }

  mutating func control(_ command: UInt32, _ parameters: Parameters) {
    let amount = parameters.amount
    switch command {
    case 0x40: insertCharacters(amount)  // @
    case 0x41: cursorUp(amount)  // A
    case 0x42: cursorDown(amount)  // B
    case 0x43, 0x61: moveCursor(amount, 0)  // C a
    case 0x44: moveCursor(-amount, 0)  // D
    case 0x45:  // E
      cursorDown(amount)
      buffer.x = 0
    case 0x46:  // F
      cursorUp(amount)
      buffer.x = 0
    case 0x47, 0x60: setCursor(amount - 1, buffer.y)  // G `
    case 0x48, 0x66:  // H f
      setCursor(parameters.count > 1 ? max(1, parameters.values[1]) - 1 : 0, amount - 1)
    case 0x49:  // I
      guard buffer.x < columns else { return }
      for _ in 0..<min(amount, columns) { buffer.x = buffer.nextTab(after: buffer.x) }
    case 0x5A:  // Z
      guard buffer.x < columns else { return }
      for _ in 0..<min(amount, columns) { buffer.x = buffer.previousTab(before: buffer.x) }
    case 0x4A: eraseInDisplay(parameters.first, sparingProtected: false)  // J
    case 0x3F4A: eraseInDisplay(parameters.first, sparingProtected: true)  // ? J
    case 0x4B: eraseInLine(parameters.first, sparingProtected: false)  // K
    case 0x3F4B: eraseInLine(parameters.first, sparingProtected: true)  // ? K
    case 0x4C: moveLines(amount, inserting: true)  // L
    case 0x4D: moveLines(amount, inserting: false)  // M
    case 0x50: deleteCharacters(amount)  // P
    case 0x53:  // S
      shiftRegion(amount, from: buffer.scrollTop, to: buffer.scrollBottom, attributes.erasing)
    case 0x54:  // T
      shiftRegion(amount, from: buffer.scrollBottom, to: buffer.scrollTop, Attributes())
    case 0x58:  // X
      restrictCursor()
      let x = buffer.x
      buffer.current.replace(x, x + amount, with: .blank(attributes.erasing))
    case 0x62: repeatPreceding(amount)  // b
    case 0x63: if parameters.first == 0 { reply("[?1;2c") }  // c
    case 0x3E63: if parameters.first == 0 { reply("[>0;276;0c") }  // > c
    case 0x64: setCursor(buffer.x, amount - 1)  // d
    case 0x65: moveCursor(0, amount)  // e
    case 0x67:  // g
      if parameters.first == 0 { buffer.setTab(buffer.x, false) }
      if parameters.first == 3 { buffer.clearTabs() }
    case 0x68: setModes(parameters, true)  // h
    case 0x6C: setModes(parameters, false)  // l
    case 0x3F68: for mode in parameters.values { setPrivateMode(mode) }  // ? h
    case 0x3F6C: for mode in parameters.values { resetPrivateMode(mode) }  // ? l
    case 0x6D: style(parameters)  // m
    case 0x6E:  // n
      if parameters.first == 5 { reply("[0n") }
      if parameters.first == 6 { reply("[\(buffer.y + 1);\(buffer.x + 1)R") }
    case 0x3F6E:  // ? n
      if parameters.first == 6 { reply("[?\(buffer.y + 1);\(buffer.x + 1)R") }
    case 0x2170: softReset()  // ! p
    case 0x2071: setCursorShape(parameters.first)  // SP q
    case 0x72: setScrollRegion(parameters)  // r
    case 0x73: saveCursor()  // s
    case 0x75: restoreCursor()  // u
    case 0x2040: shiftColumns(at: 0, amount, inserting: false)  // SP @
    case 0x2041: shiftColumns(at: 0, amount, inserting: true)  // SP A
    case 0x277D: shiftColumns(at: buffer.x, amount, inserting: true)  // ' }
    case 0x277E: shiftColumns(at: buffer.x, amount, inserting: false)  // ' ~
    case 0x2271:  // " q
      if parameters.first == 1 { attributes.background |= Attributes.Background.protected }
      if parameters.first == 0 || parameters.first == 2 {
        attributes.background &= ~Attributes.Background.protected
      }
    case 0x2470: reportMode(parameters.first)  // $ p
    case 0x3F_2470: reportPrivateMode(parameters.first)  // ? $ p
    default: break
    }
  }

  mutating func reply(_ text: String) {
    // Nobody asks for so much at once, except to have it typed into the shell.
    if replies.utf8.count < 4_096 { replies += "\u{1B}" + text }
  }

  // MARK: The cursor

  func clampedY(_ y: Int) -> Int {
    modes.origin
      ? min(buffer.scrollBottom, max(buffer.scrollTop, y)) : min(rows - 1, max(0, y))
  }

  mutating func restrictCursor(to column: Int? = nil) {
    buffer.x = min(column ?? columns - 1, max(0, buffer.x))
    buffer.y = clampedY(buffer.y)
  }

  mutating func setCursor(_ x: Int, _ y: Int) {
    buffer.x = x
    buffer.y = modes.origin ? buffer.scrollTop + y : y
    restrictCursor()
  }

  private mutating func moveCursor(_ x: Int, _ y: Int) {
    restrictCursor()
    setCursor(buffer.x + x, buffer.y + y)
  }

  private mutating func cursorUp(_ amount: Int) {
    let room = buffer.y - buffer.scrollTop
    moveCursor(0, -(room >= 0 ? min(room, amount) : amount))
  }

  private mutating func cursorDown(_ amount: Int) {
    let room = buffer.scrollBottom - buffer.y
    moveCursor(0, room >= 0 ? min(room, amount) : amount)
  }

  mutating func saveCursor() {
    buffer.savedX = buffer.x
    buffer.savedY = buffer.base + buffer.y
    buffer.savedForeground = attributes.foreground
    buffer.savedBackground = attributes.background
    buffer.savedCharset = charset
  }

  mutating func restoreCursor() {
    buffer.x = buffer.savedX
    buffer.y = max(buffer.savedY - buffer.base, 0)
    attributes.foreground = buffer.savedForeground
    attributes.background = buffer.savedBackground
    charset = buffer.savedCharset
    restrictCursor()
  }

  private mutating func setCursorShape(_ value: Int) {
    switch value {
    case 0: cursorShape = nil
    case 1, 2: cursorShape = .block
    case 3, 4: cursorShape = .underline
    case 5, 6: cursorShape = .bar
    default: break
    }
  }

  // MARK: Rows

  private mutating func lineFeed() {
    if convertsLineFeed { buffer.x = 0 }
    buffer.y += 1
    if buffer.y == buffer.scrollBottom + 1 {
      buffer.y -= 1
      buffer.scroll(attributes.erasing)
    } else if buffer.y >= rows {
      buffer.y = rows - 1
    } else {
      buffer.current.isWrapped = false
    }
    if buffer.x >= columns { buffer.x -= 1 }
  }

  private mutating func index() {
    restrictCursor()
    buffer.y += 1
    if buffer.y == buffer.scrollBottom + 1 {
      buffer.y -= 1
      buffer.scroll(attributes.erasing)
    } else if buffer.y >= rows {
      buffer.y = rows - 1
    }
    restrictCursor()
  }

  private mutating func nextLine() {
    buffer.x = 0
    index()
  }

  private mutating func reverseIndex() {
    restrictCursor()
    if buffer.y == buffer.scrollTop {
      shiftRegion(1, from: buffer.scrollBottom, to: buffer.scrollTop, attributes.erasing)
    } else {
      buffer.y -= 1
      restrictCursor()
    }
  }

  private mutating func backspace() {
    guard modes.reverseWraparound else {
      restrictCursor()
      if buffer.x > 0 { buffer.x -= 1 }
      return
    }
    restrictCursor(to: columns)
    if buffer.x > 0 {
      buffer.x -= 1
    } else if buffer.y > buffer.scrollTop, buffer.y <= buffer.scrollBottom,
      buffer.current.isWrapped
    {
      buffer.current.isWrapped = false
      buffer.y -= 1
      buffer.x = columns - 1
      let cell = buffer.current.cells[buffer.x]
      if cell.width > 0, !cell.hasContent { buffer.x -= 1 }
    }
    restrictCursor()
  }

  private mutating func setScrollRegion(_ parameters: Parameters) {
    let top = parameters.amount
    var bottom = parameters.count > 1 ? parameters.values[1] : 0
    if bottom == 0 || bottom > rows { bottom = rows }
    guard bottom > top else { return }
    buffer.scrollTop = top - 1
    buffer.scrollBottom = bottom - 1
    setCursor(0, 0)
  }

  /// Takes rows out at one end of a part of the screen and adds empty ones at the other.
  private mutating func shiftRegion(
    _ count: Int, from source: Int, to target: Int, _ attributes: Attributes
  ) {
    // After as many as it has rows, all of them are empty.
    for _ in 0..<min(count, abs(source - target) + 1) {
      buffer.lines.move(
        from: buffer.base + source, to: buffer.base + target,
        replacingWith: buffer.blankLine(attributes))
    }
  }

  private var isInScrollRegion: Bool {
    (buffer.scrollTop...buffer.scrollBottom).contains(buffer.y)
  }

  private mutating func moveLines(_ count: Int, inserting: Bool) {
    restrictCursor()
    guard isInScrollRegion else { return }
    let (from, to) =
      inserting ? (buffer.scrollBottom, buffer.y) : (buffer.y, buffer.scrollBottom)
    shiftRegion(count, from: from, to: to, attributes.erasing)
    buffer.x = 0
  }

  // MARK: Columns

  private mutating func insertCharacters(_ count: Int) {
    restrictCursor()
    let x = buffer.x
    buffer.current.insert(count, at: x, filling: .blank(attributes.erasing))
  }

  private mutating func deleteCharacters(_ count: Int) {
    restrictCursor()
    let x = buffer.x
    buffer.current.delete(count, at: x, filling: .blank(attributes.erasing))
  }

  private mutating func shiftColumns(at column: Int, _ count: Int, inserting: Bool) {
    guard isInScrollRegion else { return }
    let filling = Cell.blank(attributes.erasing)
    for row in buffer.scrollTop...buffer.scrollBottom {
      let index = buffer.base + row
      if inserting {
        buffer.lines[index].insert(count, at: column, filling: filling)
      } else {
        buffer.lines[index].delete(count, at: column, filling: filling)
      }
      buffer.lines[index].isWrapped = false
    }
  }

  // MARK: Erasing

  private mutating func erase(
    _ start: Int, _ end: Int, clearingWrap: Bool, sparingProtected: Bool
  ) {
    buffer.current.replace(
      start, end, with: .blank(attributes.erasing), sparingProtected: sparingProtected)
    if clearingWrap { buffer.current.isWrapped = false }
  }

  private mutating func eraseRows(_ range: Range<Int>, sparingProtected: Bool) {
    let filling = Cell.blank(attributes.erasing)
    for row in range {
      buffer.lines[buffer.base + row].fill(filling, sparingProtected: sparingProtected)
      buffer.lines[buffer.base + row].isWrapped = false
    }
  }

  private mutating func eraseInDisplay(_ part: Int, sparingProtected: Bool) {
    restrictCursor(to: columns)
    let (x, y) = (buffer.x, buffer.y)
    switch part {
    case 0:
      erase(x, columns, clearingWrap: x == 0, sparingProtected: sparingProtected)
      eraseRows(y + 1..<rows, sparingProtected: sparingProtected)
    case 1:
      erase(0, x + 1, clearingWrap: true, sparingProtected: sparingProtected)
      // xterm.js counts this row from the start of the history, not of the screen.
      if x + 1 >= columns, y + 1 < lineCount { buffer.lines[y + 1].isWrapped = false }
      eraseRows(0..<y, sparingProtected: sparingProtected)
    case 2: eraseRows(0..<rows, sparingProtected: sparingProtected)
    case 3: buffer.dropScrollback()
    default: break
    }
  }

  private mutating func eraseInLine(_ part: Int, sparingProtected: Bool) {
    restrictCursor(to: columns)
    let x = buffer.x
    switch part {
    case 0: erase(x, columns, clearingWrap: x == 0, sparingProtected: sparingProtected)
    case 1: erase(0, x + 1, clearingWrap: false, sparingProtected: sparingProtected)
    case 2: erase(0, columns, clearingWrap: true, sparingProtected: sparingProtected)
    default: break
    }
  }

  private mutating func alignmentPattern() {
    setCursor(0, 0)
    let first = buffer.base + buffer.y
    for row in first..<min(first + rows, lineCount) {
      buffer.lines[row].fill(Cell(0x45, width: 1, attributes))
      buffer.lines[row].isWrapped = false
    }
    setCursor(0, 0)
  }

  private mutating func softReset() {
    isCursorVisible = true
    buffer.scrollTop = 0
    buffer.scrollBottom = rows - 1
    attributes = Attributes()
    modes = Modes()
    cursorShape = nil
    resetCharsets()
    buffer.savedX = 0
    buffer.savedY = buffer.base
    buffer.savedForeground = 0
    buffer.savedBackground = 0
    buffer.savedCharset = nil
  }
}
