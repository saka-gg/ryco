import Observation

/// One item of a list topic. `id` is unique in its list and stable.
public protocol BridgeRow: Decodable, Equatable, Identifiable, Sendable where ID == String {
  /// Adds streamed text to one of the fields the contract marks as growing.
  mutating func append(_ text: String, to field: String) throws(BridgeRowError)
}

public enum BridgeRowError: Error, Equatable {
  case notAppendable(field: String)
}

extension BridgeRow {
  public mutating func append(_ text: String, to field: String) throws(BridgeRowError) {
    throw .notAppendable(field: field)
  }
}

/// A row's id, compared by its bytes as the core compares it. Two `String`s are
/// equal when they only look the same: "é.txt" written in one code point or two,
/// which are two files.
public struct RowID: Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
  public let string: String

  public init(_ string: String) {
    var string = string
    string.makeContiguousUTF8()
    self.string = string
  }

  public init(stringLiteral: String) { self.init(stringLiteral) }

  public var description: String { string }

  public static func == (left: RowID, right: RowID) -> Bool {
    left.string.utf8.count == right.string.utf8.count
      && left.string.utf8.elementsEqual(right.string.utf8)
  }

  public func hash(into hasher: inout Hasher) {
    // Always there: the text is contiguous.
    _ = string.utf8.withContiguousStorageIfAvailable {
      hasher.combine(bytes: UnsafeRawBufferPointer($0))
    }
  }
}

/// How a list changed. Applied in this order: upsert, append, splice.
public struct ListDelta<Item: BridgeRow>: Decodable, Sendable {
  public struct Append: Decodable, Equatable, Sendable {
    public let id: String
    public let field: String
    public let text: String
  }

  public struct Splice: Decodable, Equatable, Sendable {
    public let at: Int
    public let remove: Int
    public let insert: [String]
  }

  public let upsert: [Item]?
  public let append: [Append]?
  public let splice: Splice?
}

/// The delta was made for another value than the one held here.
public enum ListDeltaError: Error, Equatable {
  case unknownRow(id: String)
  case repeatedRow(id: String)
  case spliceOutOfRange
  case notAppendable(field: String)
}

/// One row, observed on its own: a view that reads `value` redraws when this
/// row changes and not when another does.
@MainActor @Observable public final class KeyedRow<Item: BridgeRow>: Identifiable {
  public nonisolated let id: RowID
  public fileprivate(set) var value: Item

  init(_ value: Item) {
    id = RowID(value.id)
    self.value = value
  }
}

/// A list the core keeps up to date. Reading `rows` observes the order only.
@MainActor @Observable public final class KeyedList<Item: BridgeRow> {
  public private(set) var rows: [KeyedRow<Item>] = []
  @ObservationIgnored private var rowByID: [RowID: KeyedRow<Item>] = [:]

  public init() {}

  public subscript(id: String) -> Item? { rowByID[RowID(id)]?.value }

  /// Rows that stay keep their identity, so a resync does not reset the views on them.
  public func replace(with items: [Item]) throws(ListDeltaError) {
    var next: [RowID: KeyedRow<Item>] = [:]
    next.reserveCapacity(items.count)
    var order: [KeyedRow<Item>] = []
    order.reserveCapacity(items.count)
    for item in items {
      let id = RowID(item.id)
      guard next[id] == nil else { throw .repeatedRow(id: item.id) }
      let row = rowByID[id] ?? KeyedRow(item)
      if row.value != item { row.value = item }
      next[id] = row
      order.append(row)
    }
    rowByID = next
    if !rows.elementsEqual(order, by: ===) { rows = order }
  }

  public func apply(_ delta: ListDelta<Item>) throws(ListDeltaError) {
    for item in delta.upsert ?? [] {
      let id = RowID(item.id)
      if let row = rowByID[id] {
        row.value = item
      } else {
        rowByID[id] = KeyedRow(item)
      }
    }
    for append in delta.append ?? [] {
      guard let row = rowByID[RowID(append.id)] else { throw .unknownRow(id: append.id) }
      do {
        try row.value.append(append.text, to: append.field)
      } catch {
        throw .notAppendable(field: append.field)
      }
    }
    if let splice = delta.splice { try apply(splice) }
    // An upserted row that no splice placed would be held and never shown.
    if rowByID.count != rows.count { throw .unknownRow(id: "") }
  }

  private func apply(_ splice: ListDelta<Item>.Splice) throws(ListDeltaError) {
    guard splice.at >= 0, splice.remove >= 0, splice.at + splice.remove <= rows.count else {
      throw .spliceOutOfRange
    }
    var inserted: [KeyedRow<Item>] = []
    inserted.reserveCapacity(splice.insert.count)
    for id in splice.insert {
      guard let row = rowByID[RowID(id)] else { throw .unknownRow(id: id) }
      inserted.append(row)
    }
    let range = splice.at..<(splice.at + splice.remove)
    let kept = Set(splice.insert.map { RowID($0) })
    for row in rows[range] where !kept.contains(row.id) { rowByID[row.id] = nil }
    rows.replaceSubrange(range, with: inserted)
  }
}
