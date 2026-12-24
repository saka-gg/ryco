import Foundation
import Testing

@testable import RycoMarkdown

struct ParserTests {
  private func parse(_ text: String, breaks: Bool = false, skills: [MarkdownSkill] = [])
    -> [Element]
  {
    var parser = IncrementalParser()
    _ = parser.update(
      text, options: ParserOptions(preservesLineBreaks: breaks, skills: skills))
    return parser.elements
  }

  private func runs(_ element: Element?) -> [Run] {
    if case .paragraph(let paragraph) = element?.content { paragraph.runs } else { [] }
  }

  private func text(_ text: String, breaks: Bool = false) -> String {
    runs(parse(text, breaks: breaks).first).map(\.text).joined()
  }

  @Test func readsInlineStyles() {
    #expect(
      runs(parse("a **b** *c* ~~d~~ `e` ***f***").first) == [
        Run(text: "a "), Run(text: "b", traits: .bold), Run(text: " "),
        Run(text: "c", traits: .italic), Run(text: " "),
        Run(text: "d", traits: .strikethrough), Run(text: " "), Run(text: "e", traits: .code),
        Run(text: " "), Run(text: "f", traits: [.bold, .italic]),
      ])
  }

  @Test func readsLineBreaks() {
    #expect(text("a\nb") == "a b")
    #expect(text("a\nb", breaks: true) == "a\u{2028}b")
    #expect(text("a  \nb") == "a\u{2028}b")
    #expect(text("a<br/>b") == "a\u{2028}b")
  }

  @Test func showsTheTextOfHTML() {
    #expect(text("Press <kbd>Esc</kbd> &amp; go") == "Press Esc & go")
    #expect(text("<p>1 &lt; 2 &hellip;</p>") == "1 < 2 …")
    #expect(parse("<!-- a note -->\n\nText").count == 1)
  }

  @Test func namesFilesByTheirLastPart() {
    let run = runs(parse("[see this](src/rpc/ws.ts#L4)").first).first
    #expect(run?.text == "ws.ts:4")
    #expect(run?.link == .file(path: "src/rpc/ws.ts", line: 4))
    #expect(run?.icon == .file("typescript"))
  }

  @Test func linksBareAddresses() {
    #expect(runs(parse("at https://a.test/b now").first).map(\.text) == [
      "at ", "https://a.test/b", " now",
    ])
  }

  @Test func labelsKnownSkills() {
    let skills = [MarkdownSkill(name: "code-review")]
    let result = runs(parse("run $code-review and $other, `$code-review`", skills: skills).first)
    #expect(result.map(\.text) == ["run ", "Code Review", " and $other, ", "$code-review"])
    #expect(result[1].icon == .skill)
  }

  @Test func placesNestedLists() {
    let elements = parse("1. a\n2. b\n   - c\n     - [x] d")
    #expect(elements.map(\.placement.leading) == [0, 0, 26, 50])
    let markers = elements.map { element -> String? in
      if case .paragraph(let paragraph) = element.content { paragraph.marker?.text } else { nil }
    }
    #expect(markers == ["1.", "2.", "◦", "☑︎"])
  }

  @Test func keepsCodeInAListItem() {
    let elements = parse("- ```js\n  a\n  ```\n- b")
    #expect(elements.count == 3)
    #expect(elements[1].content == .code(Code(language: "js", text: "a")))
    #expect(elements[1].placement.leading == 24)
  }

  @Test func joinsQuoteBars() {
    let elements = parse("> a\n>\n> > b\n>\n> c\n\nd")
    #expect(elements.map { $0.placement.bars.map(\.continues) } == [[false], [true, false], [true], []])
  }

  @Test func splitsAParagraphAtItsImages() {
    let elements = parse("before ![alt](https://a.test/b.png) after")
    #expect(elements.count == 4)
    #expect(
      elements[1].content
        == .image(ImageElement(
          link: .url(URL(string: "https://a.test/b.png")!), alternative: "alt")))
    #expect(runs(elements[2]).map(\.text) == ["alt"])
  }

  @Test func readsTables() {
    guard case .table(let table) = parse("| a | b |\n|---|---|\n| **1** | `x\\|y` |").first?.content
    else { return #expect(Bool(false)) }
    #expect(table.rows.map { $0.map { $0.map(\.text).joined() } } == [["a", "b"], ["1", "x|y"]])
  }

  /// Every version of a growing text gives the elements a whole parse gives.
  @Test(arguments: ["reply", "features"])
  func growsLikeAWholeParse(_ name: String) {
    var parser = IncrementalParser()
    let options = ParserOptions(preservesLineBreaks: true)
    var previous: [Element] = []
    for version in streamed(Samples.text(name), by: 7) {
      let unchanged = parser.update(version, options: options)
      #expect(parser.elements == parse(version, breaks: true))
      #expect(parser.elements.prefix(unchanged).elementsEqual(previous.prefix(unchanged)))
      previous = parser.elements
    }
  }

  /// The splitter against cmark itself: random texts from the pieces that make splitting hard.
  @Test func splitsNothingApart() {
    let pieces = [
      "```", "``", "~~~", " ```", "  ```", "   ```", "- ```", "1. ```ts", "> ```", "- a", " - b",
      "  - c", "10. d", "2. e", "-", "* * *", "  text", "    indented", "text", "", "", "", "# h",
      "<div>", "  <pre>", "  <!--", "-->", " b", "| a |", "|---|", "\tcode", "- \tx", "> q", "[a]: /b", "    ```", "- - ```", "---",
    ]
    var random = SplitMix(state: 1)
    let options = ParserOptions()
    for _ in 0..<20_000 {
      let count = Int.random(in: 1...12, using: &random)
      let lines = (0..<count).map { _ in pieces.randomElement(using: &random)! }
      let text = lines.joined(separator: "\n") + "\n"
      var kind = MarkdownParser.BlockKind.none
      let whole = Array(text.utf8).withUnsafeBufferPointer {
        MarkdownParser.parse($0, options: options, after: &kind)
      }
      #expect(parse(text) == whole, "\(text.debugDescription)")
    }
  }

  /// Tests repeat with the same numbers.
  private struct SplitMix: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state &+= 0x9e37_79b9_7f4a_7c15
      var z = state
      z = (z ^ (z >> 30)) &* 0xbf58_476d_1ce4_e5b9
      z = (z ^ (z >> 27)) &* 0x94d0_49bb_1331_11eb
      return z ^ (z >> 31)
    }
  }

  @Test(arguments: [
    ("<div>R&D **x**; done</div>", "R&D **x**; done"), ("<p>x & [y](z) ;</p>", "x & [y](z) ;"),
    ("<p>&copy; &#65;&#x42; &nope;</p>", "\u{a9} AB &nope;"),
  ])
  func decodesOnlyEntitiesInHTML(_ html: String, _ expected: String) {
    let text = parse(html).map { element in
      if case .paragraph(let paragraph) = element.content {
        paragraph.runs.map(\.text).joined()
      } else {
        ""
      }
    }
    #expect(text == [expected])
  }

  @Test(arguments: [">", "- ", "*", "[", "> - "])
  func survivesDeepNesting(_ piece: String) {
    #expect(!parse(String(repeating: piece, count: 3000) + " x").isEmpty)
  }

  @Test func appliesALateDefinition() {
    var parser = IncrementalParser()
    _ = parser.update("See [docs].\n\nMore.\n\n", options: ParserOptions())
    #expect(parser.update("See [docs].\n\nMore.\n\n[docs]: https://x.test\n", options: ParserOptions()) == 0)
    #expect(runs(parser.elements.first)[1].link == .url(URL(string: "https://x.test")!))
  }

  @Test func startsOverForAnotherText() {
    var parser = IncrementalParser()
    _ = parser.update("First.\n\nSecond.\n\nThird", options: ParserOptions())
    #expect(parser.update("First.\n\nOther.", options: ParserOptions()) == 1)
    #expect(parser.elements == parse("First.\n\nOther."))
  }
}
