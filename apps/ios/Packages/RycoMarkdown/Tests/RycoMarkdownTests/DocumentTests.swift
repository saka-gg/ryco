import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

@MainActor
struct DocumentTests {
  private func document(_ text: String) async -> MarkdownDocument {
    let document = MarkdownDocument()
    document.show(Samples.input(text))
    await document.settle()
    return document
  }

  /// Everything the reader sees, with its colors and places.
  private func description(_ document: MarkdownDocument) -> [String] {
    zip(document.segments, document.offsets).map { segment, y in
      let content =
        switch segment.content {
        case .text(let block): describe(block.storage)
        case .code(let block):
          "\(block.language ?? "-") \(block.text.count) "
            + block.parts.map { describe($0.storage) }.joined(separator: "\n--\n")
        case .table(let block): block.plainText
        case .image(let image): "\(image)"
        case .rule: "rule"
        }
      return "\(y) \(segment.height(width: 353)) \(segment.placement) \(content)"
    }
  }

  private func describe(_ text: NSAttributedString) -> String {
    var result = ""
    text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { attributes, range, _ in
      let color = attributes[.foregroundColor] as? RycoPlatformColor
      let font = attributes[.font] as? PlatformFont
      result += "[\(color.map { "\($0.hash)" } ?? "-") \(font?.fontName ?? "-")]"
      result += (text.string as NSString).substring(with: range)
    }
    return result
  }

  @Test func givesEveryLineItsHeight() async {
    let document = await document("- [ ] a checkbox\n- an emoji 🚀, 中文 and x² ✓\n- plain")
    // Three lines of 23 and two gaps of 4.
    #expect(document.height == 77)
  }

  /// Only what is new is replaced, so the lines above are not laid out again.
  @Test func editsOnlyTheEnd() async {
    let text = "See [a](src/a.ts) and [b](https://b.test), **then** go"
    let sheet = StyleSheet.of(RycoTypography())
    func build(_ text: String) -> NSAttributedString {
      var parser = IncrementalParser()
      _ = parser.update(text, options: ParserOptions())
      return TextBuilder.text(parser.elements, sheet)
    }
    let old = build(text)
    let edit = TextEdit(from: old, to: build(text + " on"))
    #expect(edit?.location == old.length)
    #expect(edit?.text.string == " on")
    #expect(TextEdit(from: old, to: build(text)) == nil)
  }

  /// Edits in place end up where laying out the whole text does.
  @Test(arguments: [("reply", 11), ("features", 5)])
  func growsLikeAWholeLayout(_ name: String, step: Int) async {
    let growing = MarkdownDocument()
    let text = Samples.text(name)
    for (index, version) in streamed(text, by: step).enumerated() {
      growing.show(Samples.input(version))
      if index % 3 != 0 { await growing.settle() }
      if index % 20 == 0 {
        await growing.settle()
        let whole = await document(version)
        #expect(description(growing) == description(whole))
      }
    }
    await growing.settle()
    let whole = await document(text)
    #expect(description(growing) == description(whole))
  }

  @Test func colorsLongCodeAsItGrows() async {
    let code = Samples.typescript(lines: 340)
    let growing = MarkdownDocument()
    for version in streamed("```ts\n\(code)\n```\n", by: 701) {
      growing.show(Samples.input(version))
      await growing.settle()
    }
    let whole = await document("```ts\n\(code)\n```\n")
    #expect(description(growing) == description(whole))
    guard case .code(let block) = whole.segments[0].content else { return #expect(Bool(false)) }
    #expect(block.parts.count == 4)
    #expect(block.parts.map(\.storage.string).joined(separator: "\n") == code)
    var colors: Set<RycoPlatformColor> = []
    let last = block.parts[3].storage
    last.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: last.length)) {
      if let color = $0 as? RycoPlatformColor { colors.insert(color) }
      _ = ($1, $2)
    }
    #expect(colors.count > 3)
  }

  private func colorCount(_ document: MarkdownDocument) -> Int {
    guard case .code(let block) = document.segments[0].content else { return 0 }
    return block.parts.reduce(0) { count, part in
      var runs = count
      part.storage.enumerateAttribute(
        .foregroundColor, in: NSRange(location: 0, length: part.storage.length)
      ) { _, _, _ in runs += 1 }
      return runs
    }
  }

  /// Two backticks are code until the third makes them the closing fence.
  @Test func keepsColorsWhenTheFenceCloses() async {
    let open = "```ts\n\(Samples.typescript(lines: 600))\n``"
    let document = await document(open)
    let before = colorCount(document)
    var lowest = before
    document.onChange = { [self] in lowest = min(lowest, colorCount(document)) }
    document.show(Samples.input(open + "`"))
    await document.settle()
    #expect(before > 1000)
    #expect(lowest > before - 5)
    #expect(description(document) == description(await self.document(open + "`")))
  }

  @Test func forgetsColorsWithTheLanguage() async {
    let document = await document("```swift\nlet a = 1\n```\n")
    document.show(Samples.input("```\nlet a = 1\n```\n"))
    await document.settle()
    #expect(colorCount(document) == 1)
  }

  /// As Shiki does it: the comment is still open after the line it skips.
  @Test(arguments: [999, 1000])
  func keepsTheStateAcrossALongLine(_ count: Int) async throws {
    let line = String(repeating: "x", count: count)
    let document = await document("```ts\n/*\n\(line)\nconst a = 1\n*/\n```")
    guard case .code(let block) = document.segments[0].content else { return }
    let storage = block.parts[0].storage
    let color = { (text: String) in
      storage.attribute(
        .foregroundColor, at: (storage.string as NSString).range(of: text).location,
        effectiveRange: nil) as? RycoPlatformColor
    }
    let comment = try #require(color("/*"))
    #expect(color("const") == comment)
    #expect((color(line) == comment) == (count < 1000))
  }

  /// The shell grammar goes one deeper for each of these.
  @Test func survivesALineOfArrows() async {
    let document = await document("```bash\n\(String(repeating: "<", count: 990))\necho hi\n```")
    #expect(colorCount(document) > 1)
  }

  @Test func colorsALongLineByItsCharacters() async {
    let line = { (count: Int) in
      "```ts\nconst s = \"\(String(repeating: "中", count: count))\";\n```"
    }
    #expect(colorCount(await document(line(400))) > 1)
    #expect(colorCount(await document(line(1000))) == 1)
  }

  /// A view that shows a finished part keeps it, whatever is appended.
  @Test func keepsFinishedSegments() async {
    let growing = MarkdownDocument()
    let text = Samples.long(12_000)
    var previous: [Segment] = []
    var replaced = 0
    for version in streamed(text, by: 97) {
      growing.show(Samples.input(version))
      await growing.settle()
      for (old, new) in zip(previous.dropLast(), growing.segments) where old !== new { replaced += 1 }
      previous = growing.segments
    }
    #expect(replaced == 0)
  }

  @Test func showsTheLatestVersionOnly() async {
    let document = MarkdownDocument()
    document.show(Samples.input("a"))
    for index in 0..<200 { document.show(Samples.input("a \(index)")) }
    await document.settle()
    #expect(document.shown?.text == "a 199")
  }

  @Test func cachesByWhatIsShown() async {
    let cache = DocumentCache(limit: 10)
    let first = await document("first")
    let second = await document("second")
    cache.put(first)
    #expect(cache.take(Samples.input("first", width: 200)) == nil)
    #expect(cache.take(Samples.input("first")) === first)
    #expect(cache.take(Samples.input("first")) == nil)
    cache.put(first)
    cache.put(second)
    #expect(cache.take(Samples.input("first")) == nil)
    #expect(cache.take(Samples.input("second")) === second)
  }

  /// SwiftUI cancels the task of a view that goes away.
  @Test func settlesInACancelledTask() async {
    let document = MarkdownDocument()
    document.prepare(Samples.input(Samples.reply))
    let task = Task { await document.settle() }
    task.cancel()
    await task.value
    #expect(document.isCurrent)
  }

  @Test func cachesOnlyWhatIsUpToDate() async {
    let cache = DocumentCache()
    let document = await document("one")
    document.show(Samples.input("one two"))
    cache.put(document)
    #expect(cache.take(Samples.input("one")) == nil)
    await document.settle()
    // The worker is not done with what was asked for in between.
    document.show(Samples.input(Samples.reply))
    document.show(Samples.input("one two"))
    cache.put(document)
    #expect(cache.take(Samples.input("one two")) == nil)
    await document.settle()
    cache.put(document)
    #expect(cache.take(Samples.input("one two")) === document)
  }

  @Test func findsLinksInTables() async {
    let document = await document("| a |\n|---|\n| [x](src/a.ts:3) |")
    guard case .table(let table) = document.segments[0].content else {
      return #expect(Bool(false))
    }
    var origin = table.cellOrigin(row: 1, column: 0)
    origin.x += 30
    origin.y += 10
    #expect(table.link(at: origin) == .file(path: "src/a.ts", line: 3))
    #expect(table.link(at: CGPoint(x: origin.x, y: 10)) == nil)
    #expect(table.plainText == "a\na.ts:3")
  }

  @Test func copiesTextWithoutIcons() async {
    let document = await document("1. see [x](src/a.ts) and [y](https://y.test)")
    guard case .text(let block) = document.segments[0].content else {
      return #expect(Bool(false))
    }
    #expect(block.storage.plainText == "1. see a.ts and y")
  }
}
