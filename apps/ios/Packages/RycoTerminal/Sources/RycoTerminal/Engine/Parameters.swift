/// The numbers of a control sequence: `;` separates them, `:` the ones that belong to the number
/// before. An empty one is 0, an empty one after a colon is -1.
struct Parameters: Sendable {
  private static let limit = 32
  private static let largest: Int64 = 0x7FFF_FFFF

  private(set) var values: ContiguousArray<Int> = []
  private var subvalues: ContiguousArray<Int> = []
  /// Where each number's own begin, and how many there are.
  private var ranges: ContiguousArray<(start: Int, count: Int)> = []
  private var rejectsDigits = false
  private var rejectsSubdigits = false
  private var isInSub = false

  init() {
    values.reserveCapacity(Self.limit)
    ranges.reserveCapacity(Self.limit)
    begin()
  }

  var count: Int { values.count }
  var first: Int { values[0] }
  /// The first number, where 0 and nothing both mean one.
  var amount: Int { max(1, values[0]) }

  mutating func begin() {
    values.removeAll(keepingCapacity: true)
    subvalues.removeAll(keepingCapacity: true)
    ranges.removeAll(keepingCapacity: true)
    rejectsDigits = false
    rejectsSubdigits = false
    isInSub = false
    add()
  }

  mutating func take(_ code: UInt32) {
    switch code {
    case 0x3B: add()
    case 0x3A: addSub()
    default: addDigit(Int(code) - 48)
    }
  }

  private mutating func add() {
    isInSub = false
    guard values.count < Self.limit else {
      rejectsDigits = true
      return
    }
    values.append(0)
    ranges.append((subvalues.count, 0))
  }

  private mutating func addSub() {
    isInSub = true
    guard !rejectsDigits, subvalues.count < Self.limit else {
      rejectsSubdigits = true
      return
    }
    subvalues.append(-1)
    ranges[ranges.count - 1].count += 1
  }

  private mutating func addDigit(_ digit: Int) {
    func adding(_ value: Int) -> Int {
      value == -1 ? digit : Int(min(Int64(value) * 10 + Int64(digit), Self.largest))
    }
    if rejectsDigits { return }
    if isInSub {
      guard !rejectsSubdigits, let last = subvalues.last else { return }
      subvalues[subvalues.count - 1] = adding(last)
    } else {
      values[values.count - 1] = adding(values[values.count - 1])
    }
  }

  func sub(_ index: Int) -> ArraySlice<Int> {
    let (start, count) = ranges[index]
    return Array(subvalues)[start..<start + count]
  }

  func hasSub(_ index: Int) -> Bool { ranges[index].count > 0 }
}
