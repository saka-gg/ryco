/// One row of the screen or its history.
public struct TerminalLine: Equatable, Sendable {
  var cells: ContiguousArray<Cell>
  /// Characters of more than one code point, by column. Only a cell that says so has one.
  var combined: [Int: String]?
  /// It carries on the row above: what was written did not fit there.
  public internal(set) var isWrapped: Bool

  /// Marks beyond this are left out: a program could pile up any number on one character, and then
  /// repeat it.
  private static let longestCharacter = 32

  init(columns: Int, filling: Cell = .blank(), isWrapped: Bool = false) {
    cells = ContiguousArray(repeating: filling, count: columns)
    self.isWrapped = isWrapped
  }

  var columns: Int { cells.count }

  /// Up to the last character; spaces a program wrote count, cells it never wrote do not.
  var trimmedLength: Int {
    var index = cells.count - 1
    while index >= 0 {
      if cells[index].hasContent { return index + cells[index].width }
      index -= 1
    }
    return 0
  }

  /// Nothing past the end has a width.
  func width(at column: Int) -> Int { column < cells.count ? cells[column].width : 0 }

  func text(at column: Int) -> String {
    let cell = cells[column]
    if cell.isCombined { return combined?[column] ?? "" }
    let code = cell.content & Cell.codePoint
    return code == 0 ? "" : String(Character(Unicode.Scalar(code) ?? "\u{FFFD}"))
  }

  /// What a person reads in these columns, a space for each empty one.
  public func text(from start: Int = 0, to end: Int = .max, trimmed: Bool = true) -> String {
    var column = max(0, start)
    let end = min(end, trimmed ? trimmedLength : cells.count)
    var text = ""
    while column < end {
      let characters = self.text(at: column)
      text += characters.isEmpty ? " " : characters
      column += max(1, cells[column].width)
    }
    return text
  }

  mutating func blankOut(_ column: Int, _ attributes: Attributes) {
    cells[column] = .blank(attributes)
  }

  mutating func fill(_ filling: Cell, sparingProtected: Bool = false) {
    if sparingProtected {
      for index in cells.indices where !cells[index].isProtected { cells[index] = filling }
    } else {
      combined = nil
      for index in cells.indices { cells[index] = filling }
    }
  }

  /// Adds to the character there, which a program sent in more than one piece.
  mutating func join(_ codePoint: UInt32, at column: Int, width: Int) {
    let scalar = Unicode.Scalar(codePoint) ?? "\u{FFFD}"
    var content = cells[column].content
    if content & Cell.isCombined != 0 {
      if text(at: column).unicodeScalars.count < Self.longestCharacter {
        combined?[column, default: ""].unicodeScalars.append(scalar)
      }
    } else if content & Cell.codePoint != 0 {
      var text = text(at: column)
      text.unicodeScalars.append(scalar)
      combined = combined ?? [:]
      combined?[column] = text
      content = content & ~Cell.codePoint | Cell.isCombined
    } else {
      content = codePoint | 1 << Cell.widthShift
    }
    if width > 0 {
      content = content & ~(3 << Cell.widthShift) | UInt32(width) << Cell.widthShift
    }
    cells[column].content = content
  }

  private mutating func move(_ source: Int, to target: Int) {
    cells[target] = cells[source]
    guard cells[target].isCombined else { return }
    let text = combined?[source]
    combined?[target] = text
  }

  mutating func insert(_ count: Int, at position: Int, filling: Cell) {
    let position = position % columns
    if position > 0, cells[position - 1].width == 2 { blankOut(position - 1, filling.attributes) }
    if count < columns - position {
      for index in stride(from: columns - position - count - 1, through: 0, by: -1) {
        move(position + index, to: position + count + index)
      }
      for index in position..<position + max(0, count) { cells[index] = filling }
    } else {
      for index in position..<columns { cells[index] = filling }
    }
    if cells[columns - 1].width == 2 { blankOut(columns - 1, filling.attributes) }
  }

  mutating func delete(_ count: Int, at position: Int, filling: Cell) {
    let position = position % columns
    if count < columns - position {
      for index in 0..<columns - position - count {
        move(position + count + index, to: position + index)
      }
      for index in columns - count..<columns { cells[index] = filling }
    } else {
      for index in position..<columns { cells[index] = filling }
    }
    if position > 0, cells[position - 1].width == 2 { blankOut(position - 1, filling.attributes) }
    if cells[position].width == 0, !cells[position].hasContent {
      blankOut(position, filling.attributes)
    }
  }

  mutating func replace(
    _ start: Int, _ end: Int, with filling: Cell, sparingProtected: Bool = false
  ) {
    if start > 0, start <= columns, cells[start - 1].width == 2,
      !(sparingProtected && cells[start - 1].isProtected)
    {
      blankOut(start - 1, filling.attributes)
    }
    if end > 0, end < columns, cells[end - 1].width == 2,
      !(sparingProtected && cells[end].isProtected)
    {
      blankOut(end, filling.attributes)
    }
    guard start < min(end, columns) else { return }
    for index in start..<min(end, columns)
    where !(sparingProtected && cells[index].isProtected) {
      cells[index] = filling
    }
  }

  mutating func resize(to columns: Int) {
    let missing = columns - cells.count
    if missing > 0 {
      cells.append(contentsOf: repeatElement(.blank(), count: missing))
    } else if missing < 0 {
      cells.removeLast(-missing)
      combined = combined?.filter { $0.key < columns }
    }
  }

  mutating func copy(_ count: Int, from line: TerminalLine, at source: Int, to target: Int) {
    guard count > 0 else { return }
    for index in 0..<count where cells.indices.contains(target + index) {
      // Half a wide character at the end counts for two columns, of which one is not there.
      let isThere = line.cells.indices.contains(source + index)
      let cell = isThere ? line.cells[source + index] : Cell(0, width: 0, Attributes())
      cells[target + index] = cell
      if cell.isCombined {
        combined = combined ?? [:]
        combined?[target + index] = line.combined?[source + index]
      }
    }
  }
}
