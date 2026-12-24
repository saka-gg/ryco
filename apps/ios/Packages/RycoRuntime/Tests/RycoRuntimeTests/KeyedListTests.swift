import Foundation
import Observation
import Synchronization
import Testing

@testable import RycoRuntime

@MainActor struct KeyedListTests {
  private func row(_ id: String, _ text: String = "") -> ThreadRow {
    ThreadRow(
      id: id, createdAt: "", kind: .assistant, text: text, streaming: true, message: nil,
      work: nil, plan: nil, exchange: nil, marker: nil)
  }

  private func list(_ ids: String...) throws -> KeyedList<ThreadRow> {
    let list = KeyedList<ThreadRow>()
    try list.replace(with: ids.map { row($0) })
    return list
  }

  private func delta(
    upsert: [ThreadRow]? = nil, append: [(String, String, String)]? = nil,
    splice: (at: Int, remove: Int, insert: [String])? = nil
  ) -> ListDelta<ThreadRow> {
    ListDelta(
      upsert: upsert,
      append: append?.map { .init(id: $0.0, field: $0.1, text: $0.2) },
      splice: splice.map { .init(at: $0.at, remove: $0.remove, insert: $0.insert) })
  }

  @Test func insertsRemovesAndMovesRows() throws {
    let list = try list("a", "b", "c")
    let moved = list.rows[0]
    // "a" moves to the end, "b" leaves, "d" arrives.
    try list.apply(delta(upsert: [row("d")], splice: (0, 3, ["c", "d", "a"])))
    #expect(list.rows.map(\.id) == ["c", "d", "a"])
    #expect(list.rows[2] === moved)
    #expect(list["b"] == nil)
  }

  @Test func appendsStreamedText() throws {
    let list = try list("a")
    try list.apply(delta(append: [("a", "text", "Hel"), ("a", "text", "lo")]))
    #expect(list["a"]?.text == "Hello")
  }

  @Test func rejectsADeltaMadeForAnotherValue() throws {
    let list = try list("a")
    #expect(throws: ListDeltaError.unknownRow(id: "x")) {
      try list.apply(delta(append: [("x", "text", "!")]))
    }
    #expect(throws: ListDeltaError.notAppendable(field: "kind")) {
      try list.apply(delta(append: [("a", "kind", "!")]))
    }
    #expect(throws: ListDeltaError.spliceOutOfRange) {
      try list.apply(delta(splice: (1, 1, [])))
    }
    #expect(throws: ListDeltaError.repeatedRow(id: "a")) {
      try list.replace(with: [row("a"), row("a")])
    }
  }

  /// Two files in one directory, which look the same.
  @Test func idsThatOnlyLookTheSameAreTwoRows() throws {
    let composed = "\u{E9}.txt"
    let decomposed = "e\u{301}.txt"
    #expect(composed == decomposed)
    let list = try list(composed, decomposed)
    #expect(list.rows.count == 2)
    #expect(list.rows[0].id != list.rows[1].id)
    try list.apply(delta(append: [(decomposed, "text", "x")]))
    #expect(list[composed]?.text == "")
    #expect(list[decomposed]?.text == "x")
    try list.apply(delta(splice: (0, 1, [])))
    #expect(list.rows.map(\.id.string.utf8.count) == [decomposed.utf8.count])
  }

  @Test func aChangedRowLeavesTheOrderAndOtherRowsAlone() throws {
    let list = try list("a", "b")
    let changes = Mutex<[String]>([])
    withObservationTracking {
      _ = list.rows
    } onChange: {
      changes.withLock { $0.append("rows") }
    }
    withObservationTracking {
      _ = list.rows[1].value
    } onChange: {
      changes.withLock { $0.append("b") }
    }
    try list.apply(delta(append: [("a", "text", "x")]))
    #expect(changes.withLock { $0 } == [])
    try list.replace(with: [row("a", "resynced"), row("b")])
    #expect(changes.withLock { $0 } == [])
    #expect(list["a"]?.text == "resynced")
  }
}
