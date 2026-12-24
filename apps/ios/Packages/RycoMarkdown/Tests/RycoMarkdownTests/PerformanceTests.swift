import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

/// Prints what the renderer costs. Run it with `swift test -c release -Xswiftc -enable-testing
/// --filter PerformanceTests`; a debug build is several times slower, so the limits are wide.
@MainActor @Suite(.serialized)
struct PerformanceTests {
  private let clock = ContinuousClock()
  private let text = Samples.long(20_000)

  private func milliseconds(_ durations: [Duration]) -> String {
    let sorted = durations.sorted()
    func ms(_ duration: Duration) -> String {
      String(format: "%.2f", Double(duration.components.attoseconds) / 1e15 + Double(duration.components.seconds) * 1000)
    }
    return "median \(ms(sorted[sorted.count / 2])) ms, worst \(ms(sorted.last!)) ms"
  }

  /// A view as tall as a phone's screen over `document`.
  private func screen(_ text: String) -> MarkdownContainer {
    let container = MarkdownContainer()
    container.actions = MarkdownActions(open: { _ in }, loadImage: { _, _ in .data(Data()) })
    container.show(
      MarkdownSource(
        text: text, preservesLineBreaks: true, skills: [], typography: RycoTypography()))
    return container
  }

  @Test func firstRender() async {
    var layout: [Duration] = []
    var views: [Duration] = []
    var cached: [Duration] = []
    for _ in 0..<15 {
      DocumentCache.shared.removeAll()
      for isCached in [false, true] {
        let container = screen(text)
        let start = clock.now
        let size = container.size(for: ProposedViewSize(width: 353, height: nil))
        let laidOut = clock.now
        container.frame.size = size
        container.visibleAreaForTests = CGRect(x: 0, y: size.height - 850, width: 353, height: 850)
        let end = clock.now
        if isCached {
          cached.append(end - start)
        } else {
          layout.append(laidOut - start)
          views.append(end - laidOut)
        }
        await container.document?.settle()
        container.close()
      }
    }
    print("PERF first render of 20,000 characters, layout: \(milliseconds(layout))")
    print("PERF   views for one screen: \(milliseconds(views))")
    print("PERF   both, from the cache: \(milliseconds(cached))")
    #expect(layout.sorted()[7] < .milliseconds(200))
  }

  /// On the main thread and on the worker, for each piece appended at the end.
  @Test(arguments: ["prose", "code", "table", "definition"])
  func appending(_ kind: String) async {
    let start = switch kind {
    case "code": text + "\n\n```ts\n" + Samples.typescript(lines: 200) + "\n"
    case "table":
      text + "\n\n| a | b | c |\n|---|---|---|\n"
        + String(repeating: "| one | two words | `three` |\n", count: 30)
    case "definition": text + "\n\n[docs]: https://x.test\n\n"
    default: text + "\n\n"
    }
    let piece = switch kind {
    case "code": "const total = values.reduce((sum, value) => sum + value, 0); // all of them\n"
    case "table": "| four | five `six` | seven |\n"
    default: "The supervisor asks for a **new** ticket and `retries` once more. "
    }
    let composer = Composer()
    var grown = start
    let container = screen(grown)
    let size = container.size(for: ProposedViewSize(width: 353, height: nil))
    container.visibleAreaForTests = CGRect(x: 0, y: size.height - 850, width: 353, height: 850)
    await container.document?.settle()
    _ = composer.update(Samples.input(grown), colors: true)
    while composer.update(Samples.input(grown), colors: true).needsColor {}
    var worker: [Duration] = []
    var main: [Duration] = []
    for part in streamed(String(repeating: piece, count: 12), by: 20) {
      grown = start + part
      let begin = clock.now
      _ = composer.update(Samples.input(grown), colors: true)
      worker.append(clock.now - begin)

      let document = container.document!
      var applied = Duration.zero
      document.onMeasure = { applied += $0 }
      document.show(Samples.input(grown))
      await document.settle()
      main.append(applied)
    }
    print("PERF appending \(kind), worker: \(milliseconds(worker))")
    print("PERF   main thread: \(milliseconds(main))")
    #expect(main.sorted()[main.count / 2] < .milliseconds(40))
  }

  /// Coloring a long block takes many turns, and each may only cost what it colors.
  @Test func coloringALongBlock() async {
    let document = MarkdownDocument()
    var turns: [Duration] = []
    document.onMeasure = { turns.append($0) }
    document.show(Samples.input("```ts\n\(Samples.typescript(lines: 4000))\n```"))
    await document.settle()
    print("PERF coloring 4,000 lines, main thread, \(turns.count) turns: \(milliseconds(turns))")
    print("PERF   in total: \(turns.reduce(.zero, +))")
    #expect(turns.sorted()[turns.count / 2] < .milliseconds(40))
  }

  @Test func highlighting() {
    for language in ["typescript", "swift"] {
      let sample = GrammarTests.samples.first { $0.language == language }!.code
      let lines = sample.split(separator: "\n", omittingEmptySubsequences: false)
      let code = (0..<300).map { String(lines[$0 % lines.count]) }.joined(separator: "\n")
      var times: [Duration] = []
      for _ in 0..<10 {
        let library = GrammarLibrary()
        let start = clock.now
        let grammar = library.grammar(language)!
        for _ in 0..<2 {
          let begin = times.count % 2 == 0 ? start : clock.now
          var state: RuleStack?
          for line in code.split(separator: "\n") {
            state = grammar.tokenize((Array(line.utf8) + [.newline])[...], state: state).state
          }
          times.append(clock.now - begin)
        }
      }
      let first = times.indices.filter { $0 % 2 == 0 }.map { times[$0] }
      let warm = times.indices.filter { $0 % 2 == 1 }.map { times[$0] }
      print("PERF highlighting 300 lines of \(language), with loading the grammar: \(milliseconds(first))")
      print("PERF   again: \(milliseconds(warm))")
    }
  }
}
