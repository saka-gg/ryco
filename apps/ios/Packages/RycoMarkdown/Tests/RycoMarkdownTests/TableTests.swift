import Foundation
import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

/// How wide a table's columns are.
struct TableColumnTests {
  private typealias Need = TableColumns.Need

  @Test func fillTheWidthWhenEverythingFits() {
    let widths = TableColumns.widths(
      [Need(line: 20, piece: 20), Need(line: 60, piece: 30)], available: 320, scale: 1)
    #expect(widths == [80, 240])
  }

  @Test func longTextWrapsAndShortTextDoesNot() {
    let widths = TableColumns.widths(
      [Need(line: 14, piece: 14), Need(line: 900, piece: 70)], available: 300, scale: 1)
    #expect(widths[0] >= 14)
    #expect(widths[1] > 280)
    #expect(widths.reduce(0, +) <= 300)
  }

  @Test func noColumnIsCrushed() {
    // A column of paths beside one of single words.
    let widths = TableColumns.widths(
      [Need(line: 2000, piece: 90), Need(line: 120, piece: 40)], available: 300, scale: 1)
    #expect(widths[1] >= TableColumns.readable)
    #expect(widths.reduce(0, +) <= 300)
  }

  @Test func tooManyColumnsScroll() {
    let widths = TableColumns.widths(
      Array(repeating: Need(line: 400, piece: 80), count: 5) + [Need(line: 12, piece: 12)],
      available: 300, scale: 1)
    #expect(widths == Array(repeating: TableColumns.comfortable, count: 5) + [12])
  }

  /// Reading a cell never means scrolling back and forth, even with huge text.
  @Test func aCellFitsOnTheScreen() {
    let widths = TableColumns.widths(
      Array(repeating: Need(line: 4000, piece: 900), count: 2), available: 300, scale: 3)
    #expect(widths == [240, 240])
  }

  @Test func emptyColumnsShareTheWidth() {
    #expect(TableColumns.widths([Need(), Need()], available: 300, scale: 1) == [150, 150])
    #expect(TableColumns.widths([], available: 300, scale: 1) == [])
  }
}

@MainActor
struct TableLayoutTests {
  private func table(_ text: String, width: CGFloat = 353) async throws -> TableBlock {
    let document = MarkdownDocument()
    document.show(Samples.input(text, width: width))
    await document.settle()
    for segment in document.segments {
      if case .table(let table) = segment.content { return table }
    }
    throw CancellationError()
  }

  @Test func isAsWideAsTheMessage() async throws {
    #expect(try await table("| # | Result |\n|---|---|\n| 1 | ok |").size.width == 353)
    let long = "| a | b |\n|---|---|\n| \(String(repeating: "word ", count: 60)) | ok |"
    #expect(try await table(long).size.width == 353)
    // In a list it starts further right.
    let nested = try await table("- item\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |")
    #expect(nested.size.width < 353)
    #expect(nested.size.width > 300)
  }

  @Test func scrollsWhenItsColumnsDoNotFit() async throws {
    let row = "| \(Array(repeating: "some words that need room to be read", count: 5).joined(separator: " | ")) |"
    let wide = try await table("\(row)\n|---|---|---|---|---|\n\(row)")
    #expect(wide.size.width > 5 * 160)
  }

  /// What was measured for a line stays on a line, icons and wrap marks included.
  @Test(arguments: [
    "short", "**bold** and *italic*", "`apps/ios/App/Thread.swift`", "[x](src/some/app_file.ts:3)",
    "see [y](https://example.test) now", "emoji 👩‍👩‍👧‍👦 and 漢字",
  ])
  func measuresALine(text: String) async throws {
    let table = try await table("| a |\n|---|\n| \(text) |", width: 900)
    let cell = table.rows[1].cells[0]
    let line = cell.layoutManager.usedRect(for: cell.container)
    #expect(cell.size.height == StyleSheet.of(RycoTypography()).lineHeight(.body))
    let need = table.rows[1].needs[0].line
    #expect(abs(line.width - need) <= 3, "\(line.width) \(need)")
  }

  /// Text without spaces between its words wraps too.
  @Test func wrapsChineseAndJapanese() async throws {
    let text = String(repeating: "表のセルは改行できます。", count: 4)
    let table = try await table("| a | b |\n|---|---|\n| \(text) | \(text) |")
    #expect(table.size.width == 353)
    #expect(table.rows[1].needs[0].piece < 30)
  }

  /// A cell twice as long takes about twice as long to measure, not four times.
  @Test func measuresLongCellsInLinearTime() {
    func time(_ words: Int) -> Duration {
      let text = TextBuilder.cell(
        [Run(text: String(repeating: "word ", count: words))], isHeader: false,
        StyleSheet.of(RycoTypography()))
      return (0..<3).map { _ in ContinuousClock().measure { _ = LineBreaks.widths(of: text) } }
        .min()!
    }
    _ = time(100)
    let (short, long) = (time(1000), time(8000))
    #expect(long < short * 30, "\(short) \(long)")
  }

  @Test func aGrowingTableEqualsAFinishedOne() async throws {
    let text =
      "| File | What |\n|---|---|\n| `a.ts` | one |\n| `packages/mobile-core/src/bridge.ts` | two three four five six |\n| b | c |"
    let document = MarkdownDocument()
    var grown: TableBlock?
    for part in streamed(text, by: 7) {
      document.show(Samples.input(part))
      await document.settle()
    }
    if case .table(let table) = document.segments[0].content { grown = table }
    let whole = try await table(text)
    #expect(grown?.columns == whole.columns)
    #expect(grown?.offsets == whole.offsets)
    #expect(grown?.size == whole.size)
  }
}

struct LineBreakTests {
  private func parts(_ text: String, isCode: Bool = true) -> [String] {
    LineBreaks.marking(text, isCode: isCode).split(separator: LineBreaks.mark).map(String.init)
  }

  @Test func marksPlacesInLongNames() {
    #expect(
      parts(#"D:\Dropbox\Code\my-app_v2.sln"#)
        == [#"D:\Dropbox\"#, #"Code\"#, "my-", "app_", "v2.", "sln"])
    #expect(parts("/usr/local/bin/node") == ["/usr/", "local/", "bin/", "node"])
    #expect(parts("--dangerously-skip") == ["--dangerously-", "skip"])
    #expect(parts("https://example.test/a") == ["https://example.", "test/", "a"])
    #expect(parts("release-10.23.4567") == ["release-", "10.23.4567"])
  }

  @Test func leavesOtherTextAlone() {
    #expect(parts("a/b.ts and c/d.ts") == ["a/b.ts and c/d.ts"])
    #expect(parts("well-considered e.g.something", isCode: false).count == 1)
    #expect(parts("see src/app/main_file.ts", isCode: false).count == 5)
  }

  @Test func theDriveStaysWithItsPath() {
    let path = #"see D:\Code and --force or a/b"# as NSString
    #expect(!LineBreaks.allowsLine(at: path.range(of: #"\Code"#).location, in: path))
    #expect(!LineBreaks.allowsLine(at: path.range(of: "force").location, in: path))
    #expect(LineBreaks.allowsLine(at: path.range(of: "--force").location, in: path))
    #expect(LineBreaks.allowsLine(at: path.range(of: "b", options: .backwards).location, in: path))
  }

  /// Every line of a path that wraps ends at a separator.
  @MainActor
  @Test(arguments: [150, 180, 240, 353] as [CGFloat])
  func wrapsAtSeparators(width: CGFloat) {
    let text = #"Look in `D:\Dropbox\Web\WebAR_Projekt\Assets\StreamingAssets\default-scene.json` and `apps/ios/Packages/RycoMarkdown/Sources/TableBlock.swift` now"#
    let document = MarkdownDocument()
    document.show(Samples.input(text, width: width))
    guard case .text(let block) = document.segments[0].content else { return }
    let string = block.storage.string as NSString
    var ends: [String] = []
    block.layoutManager.enumerateLineFragments(
      forGlyphRange: NSRange(location: 0, length: block.layoutManager.numberOfGlyphs)
    ) { _, _, _, glyphs, _ in
      let characters = block.layoutManager.characterRange(
        forGlyphRange: glyphs, actualGlyphRange: nil)
      ends.append(string.substring(with: characters))
    }
    #expect(ends.count > 1)
    for line in ends.dropLast() {
      #expect(line.hasSuffix(" ") || line.hasSuffix(String(LineBreaks.mark)), "\(ends)")
    }
    #expect(!block.storage.plainText.contains(LineBreaks.mark))
  }
}
