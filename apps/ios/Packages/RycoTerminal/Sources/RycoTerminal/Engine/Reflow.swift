/// Long lines follow the width: a wider screen joins what a narrow one broke, and the other way
/// round. The line the cursor is in stays as it is, since the shell draws its prompt again.
///
/// The steps are xterm.js's (`BufferReflow.ts`, `Buffer.ts`), so a turned phone shows what the
/// desktop shows at that width.
extension ScreenBuffer {
  /// How much of one row of a broken line is text, when the next row had to leave a gap in it.
  private static func length(
    _ lines: ContiguousArray<TerminalLine>, _ index: Int, columns: Int
  ) -> Int {
    if index == lines.count - 1 { return lines[index].trimmedLength }
    let last = lines[index].cells[columns - 1]
    let endsEmpty = !last.hasContent && last.width == 1
    return endsEmpty && lines[index + 1].cells[0].width == 2 ? columns - 1 : columns
  }

  mutating func widen(to newColumns: Int, rows newRows: Int) {
    var all = lines.takeAll()
    var kept = ContiguousArray<TerminalLine>()
    kept.reserveCapacity(all.count)
    var removed = 0
    let cursor = base + y
    var row = 0
    while row < all.count {
      var end = row + 1
      while end < all.count, all[end].isWrapped { end += 1 }
      if end - row == 1 || (row..<end).contains(cursor) {
        kept.append(contentsOf: all[row..<end])
        row = end
        continue
      }
      var wrapped = ContiguousArray(all[row..<end])
      for index in row..<end { all[index] = TerminalLine(columns: 0) }
      let count = Self.join(&wrapped, columns: columns, newColumns: newColumns)
      kept.append(contentsOf: wrapped[..<count])
      removed += wrapped.count - count
      row = end
    }
    lines.replaceAll(with: kept)

    guard removed > 0 else { return }
    for _ in 0..<removed {
      if base == 0 {
        if y > 0 { y -= 1 }
        if lines.count < newRows { lines.append(TerminalLine(columns: newColumns)) }
      } else {
        base -= 1
      }
    }
    savedY = max(savedY - removed, 0)
  }

  /// Fills each row from the ones after it, and says how many are still needed.
  private static func join(
    _ wrapped: inout ContiguousArray<TerminalLine>, columns: Int, newColumns: Int
  ) -> Int {
    var target = 0
    var targetColumn = length(wrapped, 0, columns: columns)
    var source = 1
    var sourceColumn = 0
    while source < wrapped.count {
      let sourceLength = length(wrapped, source, columns: columns)
      let count = min(sourceLength - sourceColumn, newColumns - targetColumn)
      wrapped[target].copy(count, from: wrapped[source], at: sourceColumn, to: targetColumn)
      targetColumn += count
      if targetColumn == newColumns {
        target += 1
        targetColumn = 0
      }
      sourceColumn += count
      if sourceColumn == sourceLength {
        source += 1
        sourceColumn = 0
      }
      // A wide character does not fit in the last column.
      if targetColumn == 0, target != 0, target < wrapped.count,
        wrapped[target - 1].cells[newColumns - 1].width == 2
      {
        wrapped[target].copy(1, from: wrapped[target - 1], at: newColumns - 1, to: 0)
        targetColumn = 1
        wrapped[target - 1].cells[newColumns - 1] = .blank()
      }
    }
    if target < wrapped.count {
      wrapped[target].replace(targetColumn, newColumns, with: .blank())
    }
    var count = wrapped.count
    while count > 1, count - 1 > target || wrapped[count - 1].trimmedLength == 0 { count -= 1 }
    return count
  }

  mutating func narrow(to newColumns: Int, rows newRows: Int) {
    var all = lines.takeAll()
    let limit = lines.limit
    /// Rows the screen no longer has room for stay readable until the end, as they do there.
    var length = all.count
    var insertions: [(start: Int, lines: ContiguousArray<TerminalLine>)] = []
    var inserted = 0

    var row = all.count - 1
    while row >= 0 {
      let last = row
      guard all[row].isWrapped || all[row].trimmedLength > newColumns else {
        row -= 1
        continue
      }
      while all[row].isWrapped, row > 0 { row -= 1 }
      if (row...last).contains(base + y) {
        row -= 1
        continue
      }

      var wrapped = ContiguousArray(all[row...last])
      let added = Self.split(
        &wrapped, columns: columns, newColumns: newColumns, blank: TerminalLine(columns: columns))
      let original = last - row + 1
      for index in 0..<original { all[row + index] = wrapped[index] }
      if added > 0 {
        insertions.append((last + 1 + inserted, ContiguousArray(wrapped[original...])))
        inserted += added
      }

      let dropped =
        base == 0 && y != length - 1
        ? max(0, y - limit + added) : max(0, length - limit + added)
      if added > dropped {
        for _ in 0..<added - dropped {
          if base == 0 {
            if y < newRows - 1 {
              y += 1
              length -= 1
            } else {
              base += 1
            }
          } else if base < min(limit, length + inserted) - newRows {
            base += 1
          }
        }
      }
      savedY = min(savedY + added, base + newRows - 1)
      row -= 1
    }

    guard !insertions.isEmpty else {
      lines.replaceAll(with: all)
      return
    }
    // From the end: what is over the limit is lost at the start.
    let count = min(limit, length + inserted)
    let total = length + inserted
    var result = ContiguousArray<TerminalLine>(
      repeating: TerminalLine(columns: newColumns), count: count)
    var source = length - 1
    var sofar = 0
    var next = 0
    var index = min(limit - 1, total - 1)
    while index >= 0 {
      if next < insertions.count, insertions[next].start > source + sofar {
        for line in insertions[next].lines.reversed() where index >= 0 {
          result[index] = line
          index -= 1
        }
        sofar += insertions[next].lines.count
        next += 1
      } else {
        guard source >= 0 else { break }
        result[index] = all[source]
        source -= 1
        index -= 1
      }
    }
    trimmed += max(0, total - limit)
    lines.replaceAll(with: result)
  }

  /// Moves what no longer fits into rows added at the end, and says how many those are.
  private static func split(
    _ wrapped: inout ContiguousArray<TerminalLine>, columns: Int, newColumns: Int,
    blank: TerminalLine
  ) -> Int {
    let lastLength = wrapped[wrapped.count - 1].trimmedLength
    let lengths = newLengths(wrapped, columns: columns, newColumns: newColumns)
    let original = wrapped.count
    let added = max(0, lengths.count - original)
    var blank = blank
    blank.isWrapped = true
    wrapped.append(contentsOf: repeatElement(blank, count: added))

    var target = lengths.count - 1
    func targetLength() -> Int { lengths.indices.contains(target) ? lengths[target] : 0 }
    var targetColumn = targetLength()
    if targetColumn == 0 {
      target -= 1
      targetColumn = targetLength()
    }
    var source = original - 1
    var sourceColumn = lastLength
    while source >= 0, wrapped.indices.contains(target) {
      let count = min(sourceColumn, targetColumn)
      wrapped[target].copy(
        count, from: wrapped[source], at: sourceColumn - count, to: targetColumn - count)
      targetColumn -= count
      if targetColumn == 0 {
        target -= 1
        targetColumn = targetLength()
      }
      sourceColumn -= count
      if sourceColumn == 0 {
        source -= 1
        sourceColumn = length(wrapped, max(source, 0), columns: columns)
      }
    }
    for index in wrapped.indices where lengths.indices.contains(index) {
      if lengths[index] < newColumns { wrapped[index].cells[lengths[index]] = .blank() }
    }
    return added
  }

  private static func newLengths(
    _ wrapped: ContiguousArray<TerminalLine>, columns: Int, newColumns: Int
  ) -> [Int] {
    var lengths: [Int] = []
    let needed = wrapped.indices.reduce(0) { $0 + length(wrapped, $1, columns: columns) }
    var column = 0
    var line = 0
    var available = 0
    while available < needed {
      if needed - available < newColumns {
        lengths.append(needed - available)
        break
      }
      column += newColumns
      let old = length(wrapped, line, columns: columns)
      if column > old {
        column -= old
        line += 1
      }
      let endsWide =
        line < wrapped.count && column > 0 && wrapped[line].width(at: column - 1) == 2
      if endsWide { column -= 1 }
      lengths.append(endsWide ? newColumns - 1 : newColumns)
      available += endsWide ? newColumns - 1 : newColumns
    }
    return lengths
  }
}
