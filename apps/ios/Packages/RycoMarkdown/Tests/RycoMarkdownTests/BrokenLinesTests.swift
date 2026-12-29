import Foundation
import Testing

@testable import RycoMarkdown

@Suite struct BrokenLinesTests {
  @Test func usualLinesStayAsTheyAre() {
    let lines = BrokenLines("one\n\ntwo é😀\n")
    #expect(lines.text == "one\n\ntwo é😀\n")
    #expect(lines.cuts.isEmpty)
    #expect(lines.lineStarts == [0, 4, 5, 13])
  }

  @Test func aLongLineIsCutAndComesBackWhole() {
    let long = String(repeating: "x", count: BrokenLines.piece - 1) + String(repeating: "😀", count: 3_000)
    let original = "first\n\(long)\nlast"
    let lines = BrokenLines(original)
    let text = lines.text as NSString
    #expect(lines.cuts.count == 3)
    #expect(lines.cuts.allSatisfy { text.character(at: $0) == 0x2029 })
    // Never through a character.
    #expect(!lines.text.contains("\u{FFFD}"))
    #expect(lines.lineStarts.count == 3)
    #expect(text.substring(from: lines.lineStarts[2]) == "last")
    #expect(lines.original(in: NSRange(location: 0, length: text.length)) == original)
    #expect(lines.original(in: NSRange(location: lines.cuts[0], length: 1)).isEmpty)
  }

  @Test(arguments: ["\"row\": 1, ", "🇩🇪", "\u{0301}"]) func aMegabyteTakesNoTime(part: String) {
    let original = String(repeating: part, count: 1_000_000 / part.utf16.count)
    let start = ContinuousClock.now
    let lines = BrokenLines(original)
    #expect(lines.cuts.count >= 498)
    #expect(ContinuousClock.now - start < .seconds(2))
  }
}
