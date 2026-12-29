import Foundation
import Testing

@testable import RycoGlance

/// The files the app hands its widgets, and what a card's state may weigh.
@Suite struct GlanceTests {
  private struct Word: Codable, Equatable { let word: String }

  private let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private var store: GlanceStore { GlanceStore(directory: root.appending(path: "widgets")) }

  private func file(_ entries: [(at: Double, word: String)], version: Int = 1) -> Data {
    let list = entries.map { #"{"at":\#($0.at * 1000),"content":{"word":"\#($0.word)"}}"# }
    return Data(#"{"v":\#(version),"entries":[\#(list.joined(separator: ","))]}"#.utf8)
  }

  @Test func theEntryThatShowsStartsNowAndLaterOnesFollow() throws {
    try store.write(file([(300, "later"), (100, "over"), (200, "now")]), kind: "agent-activity")
    let shown = store.timeline(
      Word.self, kind: "agent-activity", now: Date(timeIntervalSince1970: 250))
    #expect(shown.map(\.content.word) == ["now", "later"])
    #expect(shown.map(\.date.timeIntervalSince1970) == [250, 300])
  }

  @Test func whatThisVersionCannotReadShowsNothing() throws {
    try store.write(file([(1, "new")], version: 2), kind: "agent-activity")
    #expect(store.timeline(Word.self, kind: "agent-activity", now: .now).isEmpty)
    #expect(store.timeline(Word.self, kind: "never-written", now: .now).isEmpty)
  }

  @Test func clearingRemovesTheFilesAndNothingBesideThem() throws {
    let neighbour = root.appending(path: "excerpts.json")
    try store.write(file([(1, "a")]), kind: "agent-activity")
    try store.write(file([(1, "b")]), kind: "subscription-usage")
    try Data("{}".utf8).write(to: neighbour)
    try store.remove(kind: "agent-activity")
    #expect(store.timeline(Word.self, kind: "agent-activity", now: .now).isEmpty)
    #expect(store.timeline(Word.self, kind: "subscription-usage", now: .now).count == 1)
    try store.removeAll()
    try store.removeAll()
    #expect(store.timeline(Word.self, kind: "subscription-usage", now: .now).isEmpty)
    #expect(FileManager.default.fileExists(atPath: neighbour.path))
  }

  @Test(arguments: ["../agent", "a/b", "", "Agent", "a.b"])
  func aKindIsNeverAPath(kind: String) {
    #expect(throws: (any Error).self) { try store.write(file([(1, "a")]), kind: kind) }
  }

  @Test func onlyAnObjectOfASaneSizeIsWritten() {
    #expect(throws: (any Error).self) { try store.write(Data("[1]".utf8), kind: "a") }
    #expect(throws: (any Error).self) {
      try store.write(Data(count: GlanceStore.maxBytes + 1), kind: "a")
    }
  }

  @Test func aStateTooLargeForACardLosesRowsAndKeepsItsCounts() throws {
    let row = AgentActivityState.Row(
      title: String(repeating: "/", count: 600), project: nil, model: nil, phase: "running",
      since: nil, url: "threads/a/b")
    let state = AgentActivityState(
      counts: .init(running: 5, needsYou: 0, failed: 0, done: 0),
      rows: Array(repeating: row, count: 5), url: "", updatedAt: 1)
    let fitted = try #require(state.fitted())
    #expect(fitted.counts.running == 5)
    #expect((1..<5).contains(fitted.rows?.count ?? 0))
    #expect(try JSONEncoder().encode(fitted).count <= AgentActivityState.maxEncodedBytes)
  }

  /// `docs/live-activity-push.md`: what the Hub sends has counts alone.
  @Test func aPushedStateIsRead() throws {
    let pushed = Data(
      #"{"v":1,"origin":"remote","counts":{"running":2,"needsYou":1,"failed":0,"done":0},"updatedAt":1793234112000}"#
        .utf8)
    let state = try JSONDecoder().decode(AgentActivityState.self, from: pushed)
    #expect(state.counts.total == 3)
    #expect(state.rows == nil)
  }

  @Test func aLinkStaysInTheApp() {
    #expect(
      GlanceLink.url("threads/a/b", scheme: "ryco-native")?.absoluteString
        == "ryco-native:///threads/a/b")
    #expect(GlanceLink.url("//example.com", scheme: "ryco-native")?.scheme == "ryco-native")
  }
}
