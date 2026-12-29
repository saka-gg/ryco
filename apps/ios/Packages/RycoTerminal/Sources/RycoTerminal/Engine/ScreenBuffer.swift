/// The screen a program writes to, with what scrolled out of it. There are two: the shell's, and
/// one without history that full-screen programs borrow.
struct ScreenBuffer: Sendable {
  let hasScrollback: Bool
  let scrollback: Int
  var lines: LineList
  /// How many rows are gone from the start, so a row keeps its number while others leave.
  var trimmed = 0
  /// The first row on the screen.
  var base = 0
  var x = 0
  var y = 0
  var scrollTop = 0
  var scrollBottom: Int
  var savedX = 0
  var savedY = 0
  var savedForeground: UInt32 = 0
  var savedBackground: UInt32 = 0
  var savedCharset: Charset.Table?
  private var tabs: ContiguousArray<Bool> = []
  private(set) var columns: Int
  private(set) var rows: Int

  init(columns: Int, rows: Int, scrollback: Int?) {
    hasScrollback = scrollback != nil
    self.scrollback = scrollback ?? 0
    self.columns = columns
    self.rows = rows
    lines = LineList(limit: rows + self.scrollback)
    scrollBottom = rows - 1
    resetTabs()
    if hasScrollback { fill(Attributes()) }
  }

  mutating func fill(_ attributes: Attributes) {
    guard lines.count == 0 else { return }
    for _ in 0..<rows { lines.append(blankLine(attributes)) }
  }

  mutating func clear() {
    trimmed += lines.count
    lines = LineList(limit: rows + scrollback)
    base = 0
    x = 0
    y = 0
    scrollTop = 0
    scrollBottom = rows - 1
    resetTabs()
  }

  func blankLine(_ attributes: Attributes, isWrapped: Bool = false) -> TerminalLine {
    TerminalLine(columns: columns, filling: .blank(attributes), isWrapped: isWrapped)
  }

  /// The row the cursor is in.
  var current: TerminalLine {
    get { lines[base + y] }
    _modify { yield &lines[base + y] }
  }

  mutating func scroll(_ attributes: Attributes, isWrapped: Bool = false) {
    guard scrollTop == 0 else {
      lines.move(
        from: base + scrollTop, to: base + scrollBottom,
        replacingWith: blankLine(attributes, isWrapped: isWrapped))
      return
    }
    let bottom = base + scrollBottom
    let isLast = bottom == lines.count - 1
    let wasFull = lines.isFull
    lines.appendBlank(columns: columns, filling: .blank(attributes), isWrapped: isWrapped)
    if wasFull { trimmed += 1 } else { base += 1 }
    if !isLast {
      let target = wasFull ? bottom : bottom + 1
      lines.move(
        from: lines.count - 1, to: target,
        replacingWith: blankLine(attributes, isWrapped: isWrapped))
    }
  }

  mutating func dropScrollback() {
    let count = lines.count - rows
    guard count > 0 else { return }
    lines.removeFirst(count)
    trimmed += count
    base = max(base - count, 0)
  }

  // MARK: Tabs

  func isTab(_ column: Int) -> Bool { tabs.indices.contains(column) && tabs[column] }

  mutating func setTab(_ column: Int, _ isTab: Bool) {
    if column >= tabs.count {
      guard isTab else { return }
      tabs.append(contentsOf: repeatElement(false, count: column + 1 - tabs.count))
    }
    if column >= 0 { tabs[column] = isTab }
  }

  mutating func clearTabs() { tabs = [] }

  mutating func resetTabs() {
    tabs = []
    for column in stride(from: 0, to: columns, by: 8) { setTab(column, true) }
  }

  func nextTab(after column: Int) -> Int {
    var column = column + 1
    while column < columns, !isTab(column) { column += 1 }
    return min(column, columns - 1)
  }

  func previousTab(before column: Int) -> Int {
    var column = column - 1
    while column > 0, !isTab(column) { column -= 1 }
    return max(0, min(column, columns - 1))
  }

  // MARK: Size

  mutating func resize(columns newColumns: Int, rows newRows: Int) {
    let newLimit = newRows + scrollback
    if newLimit > lines.limit { lines.setLimit(newLimit) }

    if lines.count > 0 {
      if columns < newColumns { setWidth(newColumns) }

      var added = 0
      if rows < newRows {
        for _ in rows..<newRows where lines.count < newRows + base {
          if base > 0, lines.count <= base + y + added + 1 {
            base -= 1
            added += 1
          } else {
            lines.append(TerminalLine(columns: newColumns))
          }
        }
      } else {
        for _ in newRows..<rows where lines.count > newRows + base {
          if lines.count > base + y + 1 { lines.removeLast() } else { base += 1 }
        }
      }

      if newLimit < lines.limit {
        let excess = lines.count - newLimit
        if excess > 0 {
          lines.removeFirst(excess)
          trimmed += excess
          base = max(base - excess, 0)
          savedY = max(savedY - excess, 0)
        }
        lines.setLimit(newLimit)
      }

      x = min(x, newColumns - 1)
      y = min(y, newRows - 1) + added
      savedX = min(savedX, newColumns - 1)
      scrollTop = 0
    }
    scrollBottom = newRows - 1

    if hasScrollback, newColumns != columns {
      if newColumns > columns {
        widen(to: newColumns, rows: newRows)
      } else {
        narrow(to: newColumns, rows: newRows)
        setWidth(newColumns)
      }
    } else if newColumns < columns {
      // xterm.js leaves these rows long; nothing reads past the width.
      setWidth(newColumns)
    }

    columns = newColumns
    rows = newRows
    if lines.count > 0 {
      // With hardly any history, joining lines can leave fewer rows than the screen has.
      while lines.count < min(base + rows, lines.limit) { lines.append(blankLine(Attributes())) }
      base = lines.count - rows
    }
    let first = isTab(newColumns) ? newColumns : previousTab(before: newColumns)
    for column in stride(from: first, to: newColumns, by: 8) { setTab(column, true) }
  }

  private mutating func setWidth(_ columns: Int) {
    for index in 0..<lines.count { lines[index].resize(to: columns) }
  }
}
