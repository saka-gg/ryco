import Foundation
import Testing

@testable import RycoMarkdown

@Suite struct CodeColorsTests {
  @Test func countsInUTF16() async {
    let text = "// größe 😀\nlet x = 1\n\nlet y = \"a\"\n"
    var ranges: [NSRange] = []
    for await runs in RycoCodeColors.runs(in: text, language: "swift") {
      ranges += runs.map(\.range)
    }
    let words = ranges.compactMap { Range($0, in: text).map { String(text[$0]) } }
    #expect(words.count == ranges.count)
    #expect(words.contains { $0.contains("größe 😀") })
    #expect(words.contains { $0.trimmingCharacters(in: .whitespaces) == "let" })
    // Top to bottom, never twice, and never over the end of a line.
    #expect(zip(ranges, ranges.dropFirst()).allSatisfy { $0.upperBound <= $1.location })
    #expect(!words.contains { $0.contains("\n") })
  }

  @Test func leavesAnUnknownLanguagePlain() async {
    var count = 0
    for await runs in RycoCodeColors.runs(in: "a\nb", language: "no such language") {
      count += runs.count
    }
    #expect(count == 0)
  }
}
