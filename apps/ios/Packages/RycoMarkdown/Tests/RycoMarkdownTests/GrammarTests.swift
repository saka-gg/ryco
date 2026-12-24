import Foundation
import Testing

@testable import RycoMarkdown

/// Compares the tokenizer with Shiki, the highlighter of the other clients. The expected colors in
/// `Fixtures/shiki.json` are Shiki's own output (`Scripts/shiki-fixtures.mjs`).
@Suite struct GrammarTests {
  struct Sample: Decodable, CustomTestStringConvertible {
    let language: String
    let code: String
    /// Per line, `[UTF-16 length, light, dark, light font style, dark font style]` of each run.
    let lines: [[[String]]]
    var testDescription: String { language }
  }

  static let samples: [Sample] = {
    let url = Bundle.module.url(forResource: "Fixtures/shiki", withExtension: "json")!
    return try! JSONDecoder().decode([Sample].self, from: Data(contentsOf: url))
  }()

  @Test(arguments: samples) func matchesShiki(sample: Sample) throws {
    let grammar = try #require(GrammarLibrary().grammar(sample.language))
    var state: RuleStack?
    let lines = sample.code.split(separator: "\n", omittingEmptySubsequences: false)
    #expect(lines.count == sample.lines.count)
    for (index, line) in lines.enumerated() where !line.isEmpty {
      let bytes = Array(line.utf8) + [10]
      let result = grammar.tokenize(bytes[...], state: state)
      state = result.state
      var start = 0
      let runs = result.tokens.map { token in
        let text = String(decoding: bytes[start..<token.end], as: UTF8.self)
        start = token.end
        return [
          String(text.utf16.count), hex(token.style.light), hex(token.style.dark),
          String(token.style.lightTraits.rawValue), String(token.style.darkTraits.rawValue),
        ]
      }
      if runs != sample.lines[index] {
        let expected = sample.lines[index].map { $0.joined(separator: " ") }.joined(separator: " | ")
        let actual = runs.map { $0.joined(separator: " ") }.joined(separator: " | ")
        Issue.record("\(sample.language):\(index + 1): \(line)\nexpected \(expected)\nactual   \(actual)")
        return
      }
    }
  }

  private func hex(_ color: UInt32) -> String {
    let text = String(color, radix: 16, uppercase: true)
    let padded = String(repeating: "0", count: 8 - text.count) + text
    return "#" + (padded.hasSuffix("FF") ? String(padded.dropLast(2)) : padded)
  }
}
