import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

@MainActor @Suite(.serialized)
struct HighlightTests {
  private static let text = """
    A needle at the start.

    > A quoted needle.

    ```swift
    let first = 1
    let second = "\(String(repeating: "x", count: 80)) needle"
    ```

    | Name | Needle |
    | --- | --- |
    | one | two needles |

    No more of them.
    """

  private func document(_ text: String) -> MarkdownDocument {
    let document = MarkdownDocument()
    let source = MarkdownSource(
      text: text, preservesLineBreaks: true, skills: [], typography: RycoTypography())
    document.show(source.input(width: 353))
    return document
  }

  private let needle = try! NSRegularExpression(pattern: "needle", options: .caseInsensitive)

  @Test func findsEveryMatchInReadingOrder() throws {
    let document = document(Self.text)
    let found = try (0..<5).map { try #require(document.match($0, of: needle)) }
    let texts = found.map {
      ($0.layoutManager.textStorage!.string as NSString).substring(with: $0.range)
    }
    #expect(texts == ["needle", "needle", "needle", "Needle", "needle"])
    let places = found.map { $0.rect.offsetBy(dx: $0.origin.x, dy: $0.origin.y) }
    #expect(places.map(\.minY) == places.map(\.minY).sorted())
    #expect(places.allSatisfy { $0.width > 20 && $0.height > 10 && $0.maxY < document.height })
    // Far to the right in the code.
    #expect(places[2].minX > 353)
  }

  @Test func showsTheLastMatchWhenThereAreFewer() {
    let document = document("[a needle](https://needle.test)")
    #expect(document.match(1, of: needle)?.range == document.match(0, of: needle)?.range)
    #expect(document.match(0, of: try! NSRegularExpression(pattern: "nothing")) == nil)
  }

  @Test func marksOnlyTheCurrentMatchAndForgetsIt() throws {
    let container = MarkdownContainer()
    container.show(
      MarkdownSource(
        text: Self.text, preservesLineBreaks: true, skills: [], typography: RycoTypography()))
    _ = container.size(for: ProposedViewSize(width: 353, height: nil))
    container.highlight = MarkdownHighlight("needle", current: 1)
    let managers = try #require(container.document).segments.flatMap(\.texts)
      .map(\.block.layoutManager)
    #expect(managers.allSatisfy { $0.highlight != nil })
    #expect(managers.filter { $0.currentMatch != nil }.count == 1)
    container.highlight = MarkdownHighlight("needle")
    #expect(managers.allSatisfy { $0.highlight != nil && $0.currentMatch == nil })
    container.close()
    #expect(managers.allSatisfy { $0.highlight == nil })
  }

  #if canImport(AppKit) && !targetEnvironment(macCatalyst)
    @Test func saysWhereTheMatchIsAndScrollsCodeToIt() async throws {
      let container = MarkdownContainer()
      container.actions = MarkdownActions(open: { _ in }, loadImage: { _, _ in .data(Data()) })
      container.show(
        MarkdownSource(
          text: Self.text, preservesLineBreaks: true, skills: [], typography: RycoTypography()))
      container.frame.size = container.size(for: ProposedViewSize(width: 353, height: nil))
      let window = NSWindow(
        contentRect: container.frame, styleMask: .borderless, backing: .buffered, defer: true)
      window.contentView?.addSubview(container)
      var places: [CGRect] = []
      container.showMatch = { rect, _ in places.append(rect) }
      container.highlight = MarkdownHighlight("needle", current: 2)
      for _ in 0..<100 where places.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
      let place = try #require(places.last)
      let scroll = try #require(
        container.subviews.compactMap { $0 as? CodeSegmentView }.first?
          .subviews.compactMap { $0 as? SidewaysScrollView }.first)
      let shown = scroll.contentView.bounds
      #expect(shown.minX > 0 && shown.minX <= place.minX && shown.maxX >= place.maxX)
      container.close()
    }
  #endif
}
