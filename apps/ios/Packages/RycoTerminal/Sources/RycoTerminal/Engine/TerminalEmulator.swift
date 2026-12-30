/// Turns what a program prints into the screen a person sees.
///
/// It follows xterm.js 6 (MIT, see the app's third-party notices) case by case: the desktop and
/// the web app draw with it, and the machine cleans replayed output by its rules. The recorded
/// screens in the tests come from xterm.js itself.
///
/// A value: copying it takes a picture of the screen that later output does not touch.
public struct TerminalEmulator: Sendable {
  public enum CursorShape: Sendable { case block, underline, bar }

  public struct Modes: Equatable, Sendable {
    public internal(set) var applicationCursorKeys = false
    public internal(set) var applicationKeypad = false
    public internal(set) var bracketedPaste = false
    public internal(set) var sendsFocus = false
    /// The program is in the middle of a frame: show the last one until it is done.
    public internal(set) var isHoldingFrame = false
    var insert = false
    var origin = false
    var reverseWraparound = false
    var wraparound = true
  }

  enum MouseProtocol { case none, x10, vt200, drag, any }
  enum MouseEncoding { case standard, sgr, sgrPixels }

  public private(set) var columns: Int
  public private(set) var rows: Int
  public internal(set) var modes = Modes()
  public internal(set) var title = ""
  /// How often the bell rang.
  public internal(set) var bells = 0
  public internal(set) var isCursorVisible = true
  public internal(set) var cursorShape: CursorShape?
  public internal(set) var palette: TerminalPalette
  /// Which terminal this is a picture of, for whoever shows it: a new start is another one.
  public internal(set) var identity = 0
  /// Rows were joined or broken anew, so numbers from before mean other rows.
  public private(set) var layout = 0

  var normal: ScreenBuffer
  var alternate: ScreenBuffer
  public internal(set) var isAlternate = false
  var attributes = Attributes()
  var mouseProtocol = MouseProtocol.none
  var mouseEncoding = MouseEncoding.standard
  var blinks = false
  var convertsLineFeed = false
  var replies = ""

  private var charsets: [Charset.Table?] = [nil, nil, nil, nil]
  private var level = 0
  var charset: Charset.Table?

  // The parser, between one piece of output and the next.
  private var state = ParserState.ground
  private var collected: UInt32 = 0
  private var parameters = Parameters()
  private var text = String.UnicodeScalarView()
  private var textLength = 0
  private var isTextTooLong = false
  private var statusCommand: UInt32 = 0
  /// The width of the character just printed, when nothing came between; a mark joins it.
  private var preceding = 0

  /// Of a command's text. xterm.js reads ten million, which is more than this phone can spare for
  /// a program that means harm; what programs really send is far below.
  private static let longestText = 65_536

  public init(columns: Int, rows: Int, scrollback: Int = 5_000, palette: TerminalPalette) {
    let (columns, rows) = (max(2, columns), max(1, rows))
    self.columns = columns
    self.rows = rows
    self.palette = palette
    normal = ScreenBuffer(columns: columns, rows: rows, scrollback: scrollback)
    alternate = ScreenBuffer(columns: columns, rows: rows, scrollback: nil)
  }

  var buffer: ScreenBuffer {
    get { isAlternate ? alternate : normal }
    _modify {
      if isAlternate { yield &alternate } else { yield &normal }
    }
  }

  // MARK: What is on it

  /// Rows, the history first.
  public var lineCount: Int { buffer.lines.count }
  /// The first row of the screen; those before it are history.
  public var screenStart: Int { buffer.base }
  /// How many rows are gone from the start. A row's index plus this never changes.
  public var trimmedCount: Int { buffer.trimmed }
  public var cursorColumn: Int { min(buffer.x, columns - 1) }
  /// Among all rows.
  public var cursorLine: Int { buffer.base + buffer.y }

  public func line(_ index: Int) -> TerminalLine { buffer.lines[index] }

  /// What the program asked and wants an answer to, once.
  public mutating func takeReplies() -> String {
    defer { replies = "" }
    return replies
  }

  public mutating func resize(columns newColumns: Int, rows newRows: Int) {
    let (newColumns, newRows) = (max(2, newColumns), max(1, newRows))
    guard newColumns != columns || newRows != rows else { return }
    if newColumns != columns { layout += 1 }
    normal.resize(columns: newColumns, rows: newRows)
    alternate.resize(columns: newColumns, rows: newRows)
    columns = newColumns
    rows = newRows
  }

  // MARK: Reading

  public mutating func write(_ output: String) {
    var codes = ContiguousArray<UInt32>()
    codes.reserveCapacity(output.utf8.count)
    for scalar in output.unicodeScalars where scalar.value != 0xFEFF { codes.append(scalar.value) }
    codes.withUnsafeBufferPointer { parse($0) }
  }

  private mutating func parse(_ codes: UnsafeBufferPointer<UInt32>) {
    let table = ParserTable.shared.transitions
    var index = 0
    while index < codes.count {
      let code = codes[index]
      let transition =
        table[
          Int(state) * ParserTable.columns
            + Int(code < ParserTable.printable ? code : ParserTable.printable)]
      var next = transition & 0x0F
      switch transition >> 4 {
      case ParserAction.print:
        var end = index + 1
        while end < codes.count, Self.isPrintable(codes[end]) { end += 1 }
        print(UnsafeBufferPointer(rebasing: codes[index..<end]))
        index = end - 1
      case ParserAction.execute:
        execute(code)
        preceding = 0
      case ParserAction.csiDispatch:
        control(collected &<< 8 | code, parameters)
        preceding = 0
      case ParserAction.param:
        parameters.take(code)
        while index + 1 < codes.count, (0x30..<0x3C).contains(codes[index + 1]) {
          index += 1
          parameters.take(codes[index])
        }
      case ParserAction.collect:
        collected = collected &<< 8 | code
      case ParserAction.escDispatch:
        escape(collected &<< 8 | code)
        preceding = 0
      case ParserAction.clear:
        clearParameters()
      case ParserAction.dcsHook:
        statusCommand = collected &<< 8 | code
        beginText()
      case ParserAction.dcsPut:
        var end = index + 1
        while end < codes.count, Self.isPassedThrough(codes[end]) { end += 1 }
        if statusCommand == 0x2471 { collectText(codes[index..<end]) }
        index = end - 1
      case ParserAction.dcsUnhook:
        if statusCommand == 0x2471, !isTextTooLong, code != 0x18, code != 0x1A {
          reportStatus(String(text))
        }
        beginText()
        if code == 0x1B { next = ParserState.escape }
        clearParameters()
        preceding = 0
      case ParserAction.oscStart:
        beginText()
      case ParserAction.oscPut:
        var end = index + 1
        while end < codes.count, codes[end] >= 0x20, codes[end] <= 0x7F || codes[end] >= 0xA0 {
          end += 1
        }
        collectText(codes[index..<end])
        index = end - 1
      case ParserAction.oscEnd:
        if !isTextTooLong, code != 0x18, code != 0x1A { command(String(text)) }
        beginText()
        if code == 0x1B { next = ParserState.escape }
        clearParameters()
        preceding = 0
      default:
        break
      }
      state = next
      index += 1
    }
  }

  private static func isPrintable(_ code: UInt32) -> Bool {
    code >= 0x20 && (code <= 0x7E || code >= ParserTable.printable)
  }

  private static func isPassedThrough(_ code: UInt32) -> Bool {
    code != 0x18 && code != 0x1A && code != 0x1B && (code <= 0x7F || code >= 0xA0)
  }

  private mutating func clearParameters() {
    parameters.begin()
    collected = 0
  }

  private mutating func beginText() {
    text.removeAll()
    textLength = 0
    isTextTooLong = false
  }

  private mutating func collectText(_ codes: Slice<UnsafeBufferPointer<UInt32>>) {
    guard !isTextTooLong else { return }
    textLength += codes.count
    guard textLength <= Self.longestText else {
      text.removeAll()
      isTextTooLong = true
      return
    }
    text.append(contentsOf: codes.lazy.compactMap(Unicode.Scalar.init))
  }

  // MARK: Characters

  private mutating func print(_ codes: UnsafeBufferPointer<UInt32>) {
    let writer = (attributes: attributes, columns: columns, wraps: modes.wraparound)
    if buffer.x > 0, buffer.current.width(at: buffer.x - 1) == 2 {
      buffer.current.blankOut(buffer.x - 1, attributes)
    }
    var index = 0
    while index < codes.count {
      if charset == nil, !modes.insert, buffer.x < columns {
        let written = buffer.writePlain(
          UnsafeBufferPointer(rebasing: codes[index...]), writer.attributes)
        if written > 0 {
          index += written
          preceding = 1
          continue
        }
      }
      put(codes[index], writer.attributes)
      index += 1
    }
    let x = buffer.x
    if x < columns, buffer.current.width(at: x) == 0, !buffer.current.cells[x].hasContent {
      buffer.current.blankOut(x, attributes)
    }
  }

  private mutating func put(_ code: UInt32, _ attributes: Attributes) {
    let code = code < 127 ? charset?[code] ?? code : code
    var width = CharacterWidth.of(code)
    let joins = width == 0 && preceding != 0
    if joins { width = preceding }
    preceding = width

    if buffer.x + (joins ? 0 : width) > columns {
      if modes.wraparound {
        var gap = buffer.x
        while gap < columns {
          buffer.current.blankOut(gap, attributes)
          gap += 1
        }
        buffer.x = 0
        buffer.y += 1
        if buffer.y == buffer.scrollBottom + 1 {
          buffer.y -= 1
          buffer.scroll(attributes.erasing, isWrapped: true)
        } else {
          buffer.y = min(buffer.y, rows - 1)
          buffer.current.isWrapped = true
        }
      } else {
        buffer.x = columns - 1
        if width == 2 { return }
      }
    }

    if joins, buffer.x > 0 {
      let column = buffer.x - (buffer.current.width(at: buffer.x - 1) > 0 ? 1 : 2)
      if (0..<columns).contains(column) {
        buffer.current.join(code, at: column, width: width)
      }
      return
    }

    if modes.insert {
      buffer.current.insert(width, at: buffer.x, filling: .blank(attributes))
    }
    if buffer.x < columns {
      buffer.current.cells[buffer.x] = Cell(code, width: UInt32(width), attributes)
    }
    buffer.x += 1
    if width == 2 {
      if buffer.x < columns { buffer.current.cells[buffer.x] = Cell(0, width: 0, attributes) }
      buffer.x += 1
    }
  }

  /// The same text again, which `CSI b` asks for.
  mutating func repeatPreceding(_ count: Int) {
    guard preceding > 0, buffer.x >= preceding, buffer.x - preceding < columns else { return }
    let text = buffer.current.text(at: buffer.x - preceding).unicodeScalars.map(\.value)
    guard !text.isEmpty else { return }
    // A number can be two billion, and one character carry many marks. No program repeats more
    // than a screen, and one that asks for it over and over must not stop everything else.
    let count = min(count, max(1, max(columns * rows, 1_000) / text.count))
    let codes = ContiguousArray((0..<count).flatMap { _ in text })
    codes.withUnsafeBufferPointer { print($0) }
  }

  // MARK: Character sets

  mutating func useLevel(_ level: Int) {
    self.level = level
    charset = charsets[level]
  }

  mutating func setCharset(_ level: Int, _ charset: Charset.Table?) {
    charsets[level] = charset
    if self.level == level { self.charset = charset }
  }

  mutating func resetCharsets() {
    charsets = [nil, nil, nil, nil]
    level = 0
    charset = nil
  }

  /// `ESC c`: as it was when it started, history included.
  mutating func reset() {
    let trimmed = normal.trimmed + normal.lines.count
    normal = ScreenBuffer(columns: columns, rows: rows, scrollback: normal.scrollback)
    normal.trimmed = trimmed
    alternate = ScreenBuffer(columns: columns, rows: rows, scrollback: nil)
    isAlternate = false
    attributes = Attributes()
    resetCharsets()
    modes = Modes()
    mouseProtocol = .none
    mouseEncoding = .standard
    isCursorVisible = true
    cursorShape = nil
    clearParameters()
  }
}

extension ScreenBuffer {
  /// The common case, in one go: characters of one column that fit in the row.
  mutating func writePlain(
    _ codes: UnsafeBufferPointer<UInt32>, _ attributes: Attributes
  ) -> Int {
    let room = min(codes.count, columns - x)
    let start = x
    var written = 0
    lines[base + y].cells.withUnsafeMutableBufferPointer { cells in
      while written < room {
        let code = codes[written]
        guard code < 127 || CharacterWidth.of(code) == 1 else { break }
        cells[start + written] = Cell(code, width: 1, attributes)
        written += 1
      }
    }
    x += written
    return written
  }
}
