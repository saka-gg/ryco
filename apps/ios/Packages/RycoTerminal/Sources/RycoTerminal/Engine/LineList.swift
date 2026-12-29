/// The rows, oldest first. A full list drops the oldest one for each that comes, without moving
/// the others. A copy is cheap: rows are shared until one of them is written to.
struct LineList: Sendable {
  private var storage: ContiguousArray<TerminalLine> = []
  private var head = 0
  private(set) var limit: Int

  init(limit: Int) { self.limit = limit }

  var count: Int { storage.count }
  var isFull: Bool { storage.count == limit }

  private func position(_ index: Int) -> Int {
    let position = head + index
    return position < storage.count ? position : position - storage.count
  }

  subscript(index: Int) -> TerminalLine {
    get { storage[position(index)] }
    _modify { yield &storage[position(index)] }
  }

  mutating func append(_ line: TerminalLine) {
    if storage.count < limit {
      straighten()
      storage.append(line)
    } else {
      storage[head] = line
      head = head + 1 == storage.count ? 0 : head + 1
    }
  }

  /// The same as `append` with an empty row, in the memory of the one that leaves.
  mutating func appendBlank(columns: Int, filling: Cell, isWrapped: Bool) {
    guard storage.count == limit, storage[head].columns == columns else {
      append(TerminalLine(columns: columns, filling: filling, isWrapped: isWrapped))
      return
    }
    storage[head].fill(filling)
    storage[head].isWrapped = isWrapped
    head = head + 1 == storage.count ? 0 : head + 1
  }

  mutating func removeLast() {
    straighten()
    storage.removeLast()
  }

  mutating func removeFirst(_ count: Int) {
    guard count > 0 else { return }
    straighten()
    storage.removeFirst(min(count, storage.count))
  }

  /// Takes one row out and puts another in, so the ones between move by one.
  mutating func move(from source: Int, to target: Int, replacingWith line: TerminalLine) {
    var index = source
    let step = source < target ? 1 : -1
    while index != target {
      storage.swapAt(position(index), position(index + step))
      index += step
    }
    storage[position(target)] = line
  }

  mutating func setLimit(_ limit: Int) {
    straighten()
    self.limit = limit
    if storage.count > limit { storage.removeFirst(storage.count - limit) }
  }

  /// All rows, the oldest first.
  mutating func takeAll() -> ContiguousArray<TerminalLine> {
    straighten()
    defer { storage = [] }
    return storage
  }

  mutating func replaceAll(with lines: ContiguousArray<TerminalLine>) {
    head = 0
    storage = lines
  }

  /// The oldest row first in memory too.
  mutating func straighten() {
    guard head > 0 else { return }
    storage = ContiguousArray(storage[head...] + storage[..<head])
    head = 0
  }
}
