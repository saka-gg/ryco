import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The lines of a diff, laid out for real.
@MainActor struct DiffViewTests {
  private static let labels = DiffLabels()

  /// `count` lines, every second one taken out and put back changed.
  private static func diff(_ count: Int, first: Int = 1) -> DiffContent {
    let kinds = (0..<count).map { $0 % 2 == 0 ? "-" : "+" }.joined()
    let text = (0..<count).map { "export const value\($0) = compute(\($0), \"text\"); // line \($0)" }
      .joined(separator: "\n")
    let start = DiffSection(
      line: 0, oldLine: first, newLine: first, heading: "", label: "", gap: nil)
    return DiffContent(
      revision: "\(count)-\(first)", language: "typescript", kinds: kinds, text: text,
      sections: [start])
  }

  private func show(
    _ diff: DiffContent, wraps: Bool, cards: [DiffCard] = []
  ) async throws -> (TestWindow, UITableView) {
    let window = try TestWindow(
      DiffView(
        diff: diff, wraps: wraps, labels: Self.labels, neighbours: DiffNeighbours(),
        turn: { _ in }, expand: { _ in }, cards: cards,
        card: { id in
          AnyView(
            VStack(alignment: .leading) {
              Text("carol · 2h")
              Text("Why is \(id) computed here, and not where the table is read the first time?")
              HStack { Button("Reply") {}; Button("Resolve") {} }
            }
            .padding())
        }))
    try await eventually("The lines never appeared.") {
      window.first(UITableView.self)?.visibleCells.isEmpty == false
    }
    return (window, try #require(window.first(UITableView.self)))
  }

  /// Prints what each frame costs the main thread while 5,000 changed lines go by at a screen's
  /// height every four frames, as in a hard fling. A debug build in the simulator: for comparing,
  /// so the limit is wide.
  @Test(arguments: [(false, 0), (true, 0), (false, 200)])
  func aFrameOfALargeDiffCosts(wraps: Bool, comments: Int) async throws {
    let cards = (0..<comments).map {
      DiffCard(id: "\($0)", place: .under(DiffAnchor(line: $0 * 12 + 1, side: .right)))
    }
    let start = ContinuousClock.now
    let (window, table) = try await show(Self.diff(5000), wraps: wraps, cards: cards)
    defer { window.close() }
    let opened = (ContinuousClock.now - start) / .milliseconds(1)
    // Until the colors have arrived.
    try await Task.sleep(for: .seconds(2))
    var frames: [Double] = []
    while table.contentOffset.y < 60_000 {
      let start = ContinuousClock.now
      table.contentOffset.y += 200
      table.layoutIfNeeded()
      CATransaction.flush()
      frames.append((ContinuousClock.now - start) / .milliseconds(1))
      try await Task.sleep(for: .milliseconds(4))
    }
    frames.sort()
    print(
      String(
        format: "PERF 5,000 lines\(wraps ? ", wrapped" : ""), \(comments) comments: shown after %.0f ms; "
          + "a frame costs median %.1f ms, 95 %% under %.1f ms, worst %.1f ms (%d frames)",
        opened, frames[frames.count / 2], frames[frames.count * 95 / 100], frames.last!,
        frames.count))
    #expect(table.numberOfRows(inSection: 0) == 5000 + comments)
    #expect(table.visibleCells.count < 60)
    #expect(frames[frames.count / 2] < 50)
  }

  /// Tabs are drawn wider, and a line is drawn no further than its first thousand letters.
  @Test func findsWhatIsNotDrawn() async throws {
    let long = String(repeating: "x", count: 5000) + " needle"
    let rows = await DiffRows.read(
      DiffContent(
        revision: "1", language: "", kinds: "@ +!",
        text: ["needle", "\tone\tNeedle needles", long, "needle"].joined(separator: "\n"),
        sections: []))
    func find(
      _ query: String, _ options: NSString.CompareOptions = .caseInsensitive,
      _ word: UITextSearchOptions.WordMatchMethod = .contains
    ) async -> [DiffSearch.Match]? {
      await DiffSearch.matches(of: query, in: rows, options: options, word: word)
    }
    #expect(
      await find("needle") == [
        .init(line: 1, range: NSRange(location: 11, length: 6)),
        .init(line: 1, range: NSRange(location: 18, length: 6)),
        .init(line: 2, range: NSRange(location: 1000, length: 1)),
      ])
    #expect(await find("needle", []).map(\.count) == 2)
    #expect(await find("needle", .caseInsensitive, .fullWord).map(\.count) == 2)
    let drawn = rows.rows[1].text as NSString
    #expect(drawn.substring(with: NSRange(location: 11, length: 6)) == "Needle")
  }

  /// The lines can change while somebody is looking: the places in the old ones go at once.
  @Test func forgetsWhatItFoundInOtherLines() async throws {
    func rows(_ revision: String, _ text: String) async -> DiffRows {
      await DiffRows.read(
        DiffContent(
          revision: revision, language: "",
          kinds: "@" + String(repeating: "+", count: text.split(separator: "\n").count),
          text: "\n" + text, sections: []))
    }
    let (found, changes) = AsyncStream.makeStream(of: Void.self)
    let search = DiffSearch(await rows("1", "one\ntwo\nneedle")) { _ in changes.yield() }
    search.performSearch(query: "needle", options: nil)
    for await _ in found where search.found != nil { break }
    #expect(search.found?.line == 3)
    search.lines = await rows("2", "needle")
    #expect(search.found == nil && search.resultCount == 0)
    #expect(search.ranges(in: 3).isEmpty)
    for await _ in found where search.found != nil { break }
    #expect(search.found?.line == 1)
  }

  /// Five and six digits need a wider column than the usual one.
  @Test func highLineNumbersAreWhole() async throws {
    let (window, table) = try await show(Self.diff(4, first: 123_456), wraps: false)
    defer { window.close() }
    let cell = try #require(table.visibleCells.first)
    var views: [UIView] = [cell]
    var number: UILabel?
    while let view = views.popLast() {
      if let label = view as? UILabel, label.text == "123456" { number = label }
      views += view.subviews
    }
    let label = try #require(number)
    #expect(label.intrinsicContentSize.width <= label.bounds.width)
  }

  /// A comment is as wide as the screen and stays there when the code moves sideways.
  @Test func aCommentKeepsTheWidthOfTheScreen() async throws {
    let card = DiffCard(id: "one", place: .under(DiffAnchor(line: 1, side: .left)))
    let (window, table) = try await show(Self.diff(20), wraps: false, cards: [card])
    defer { window.close() }
    let cell = try #require(table.visibleCells.compactMap { $0 as? DiffCardCell }.first)
    let sideways = try #require(table.superview as? UIScrollView)
    #expect(table.indexPath(for: cell)?.row == 1)
    #expect(table.bounds.width > sideways.bounds.width)
    cell.layoutIfNeeded()
    #expect(cell.contentView.frame.width == sideways.bounds.width)
    #expect(cell.bounds.height > 60)
    sideways.contentOffset.x = 40
    cell.layoutIfNeeded()
    #expect(cell.contentView.frame.minX == 40)
  }

  @Test func cardsStandUnderTheirLines() async throws {
    let rows = await DiffRows.read(Self.diff(6))
    let cards = [
      DiffCard(id: "end", place: .end),
      DiffCard(id: "b", place: .under(DiffAnchor(line: 2, side: .right))),
      DiffCard(id: "c", place: .under(DiffAnchor(line: 2, side: .right))),
      DiffCard(id: "a", place: .under(DiffAnchor(line: 1, side: .left))),
      DiffCard(id: "gone", place: .under(DiffAnchor(line: 99, side: .left))),
      DiffCard(id: "top", place: .top),
    ]
    let layout = DiffLayout(rows, cards: cards)
    let names = (0..<layout.count).map { row in
      switch layout[row] {
      case .line(let line): "\(line)"
      case .card(let card): card.id
      }
    }
    #expect(names == ["top", "0", "a", "1", "2", "3", "b", "c", "4", "5", "end", "gone"])
    #expect((0..<6).map(layout.row(ofLine:)) == [1, 3, 4, 5, 8, 9])
  }

  @Test func aTapPicksExtendsAndLetsGo() async throws {
    var diff = Self.diff(6)
    diff.sections.append(
      DiffSection(line: 4, oldLine: 50, newLine: 50, heading: "", label: "", gap: nil))
    let rows = await DiffRows.read(diff)
    #expect(rows.selection(nil, tapping: 1) == 1...1)
    #expect(rows.selection(1...1, tapping: 3) == 1...3)
    #expect(rows.selection(1...3, tapping: 0) == 0...3)
    #expect(rows.selection(0...3, tapping: 2) == 2...2)
    #expect(rows.selection(2...2, tapping: 2) == nil)
    // Another hunk is another place.
    #expect(rows.selection(1...3, tapping: 5) == 5...5)
    let ends = try #require(rows.anchors(of: 0...3))
    #expect(ends.from == DiffAnchor(line: 1, side: .left))
    #expect(ends.to == DiffAnchor(line: 2, side: .right))
  }
}
