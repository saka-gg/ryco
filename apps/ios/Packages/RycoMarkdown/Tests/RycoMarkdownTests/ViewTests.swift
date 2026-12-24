import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

@MainActor @Suite(.serialized)
struct ViewTests {
  private func container(_ text: String) -> MarkdownContainer {
    let container = MarkdownContainer()
    container.actions = MarkdownActions(open: { _ in }, loadImage: { _, _ in .data(Data()) })
    container.show(source(text))
    return container
  }

  private func source(_ text: String) -> MarkdownSource {
    MarkdownSource(
      text: text, preservesLineBreaks: true, skills: [], typography: RycoTypography())
  }

  private func textViews(in view: PlatformView) -> [MarkdownTextView] {
    view.subviews.flatMap { view in
      (view as? MarkdownTextView).map { [$0] } ?? textViews(in: view)
    }
  }

  private func length(_ view: MarkdownTextView) -> Int {
    #if canImport(UIKit)
      view.textStorage.length
    #else
      view.textStorage!.length
    #endif
  }

  private let width = ProposedViewSize(width: 353, height: nil)

  @Test func makesViewsNearTheScreenOnly() {
    DocumentCache.shared.removeAll()
    let container = container(Samples.long(40_000))
    let height = container.size(for: width).height
    let screen = CGRect(x: 0, y: 0, width: 353, height: 850)
    container.visibleAreaForTests = screen
    let top = textViews(in: container).count
    #expect(top > 0 && top < 12)
    container.visibleAreaForTests = screen.offsetBy(dx: 0, dy: height - 850)
    #expect(textViews(in: container).count < 12)
    #expect(container.subviews.map(\.frame.maxY).max() == height)
  }

  /// A list that scrolls back makes new views over the layout the old ones had.
  @Test func showsACachedDocumentAgain() {
    DocumentCache.shared.removeAll()
    for _ in 0..<3 {
      autoreleasepool {
        let container = container(Samples.reply)
        let size = container.size(for: width)
        container.visibleAreaForTests = CGRect(origin: .zero, size: size)
        #expect(size.height > 1500)
        #expect(textViews(in: container).allSatisfy { length($0) > 0 })
        container.close()
        #expect(container.subviews.isEmpty)
      }
    }
  }

  #if canImport(AppKit) && !targetEnvironment(macCatalyst)
    /// UIKit gives apps no way to make the `UITextItem` a tap comes with, so only AppKit is tested.
    @Test func opensAClickedLink() throws {
      let container = container("See [a](/work/a.swift:12) and [b](https://b.test/x).")
      var opened: [MarkdownLink] = []
      container.actions = MarkdownActions(open: { opened.append($0) }, loadImage: { _, _ in .data(Data()) })
      container.visibleAreaForTests = CGRect(origin: .zero, size: container.size(for: width))
      let view = textViews(in: container)[0]
      let storage = try #require(view.textStorage)
      storage.enumerateAttribute(.link, in: NSRange(location: 0, length: storage.length)) {
        link, range, _ in
        if let link { #expect(view.textView(view, clickedOnLink: link, at: range.location)) }
      }
      #expect(opened.count == 2)
      guard case .file("/work/a.swift", 12, _) = opened.first else {
        Issue.record("\(opened)")
        return
      }
      guard case .url(URL(string: "https://b.test/x")!) = opened.last else {
        Issue.record("\(opened)")
        return
      }
    }
  #endif

  @Test func triesAFailedImageAgainWithTheNewLoader() async throws {
    let container = container("![a](https://a.test/a.png)")
    let (calls, call) = AsyncStream.makeStream(of: String.self)
    func actions(_ name: String) -> MarkdownActions {
      MarkdownActions(
        open: { _ in },
        loadImage: { _, _ in
          call.yield(name)
          throw URLError(.notConnectedToInternet)
        })
    }
    container.actions = actions("first")
    container.visibleAreaForTests = CGRect(origin: .zero, size: container.size(for: width))
    var names = calls.makeAsyncIterator()
    #expect(await names.next() == "first")
    // Let the view hear of the failure.
    try await Task.sleep(for: .seconds(0.3))
    container.actions = actions("second")
    #expect(await names.next() == "second")
  }

  @Test func stopsLoadingAnImageThatScrolledAway() async {
    let container = container("![a](https://a.test/a.png)")
    let (events, event) = AsyncStream.makeStream(of: String.self)
    container.actions = MarkdownActions(
      open: { _ in },
      loadImage: { _, _ in
        event.yield("started")
        do { try await Task.sleep(for: .seconds(60)) } catch { event.yield("cancelled") }
        throw CancellationError()
      })
    container.visibleAreaForTests = CGRect(origin: .zero, size: container.size(for: width))
    var names = events.makeAsyncIterator()
    #expect(await names.next() == "started")
    container.close()
    #expect(await names.next() == "cancelled")
  }

  @Test func keepsTheSelectionWhileTextGrows() async {
    let container = container("Some **bold** text that")
    let size = container.size(for: width)
    container.visibleAreaForTests = CGRect(origin: .zero, size: size)
    let view = textViews(in: container)[0]
    let selection = NSRange(location: 5, length: 4)
    #if canImport(UIKit)
      view.selectedRange = selection
    #else
      view.setSelectedRange(selection)
    #endif
    container.show(source("Some **bold** text that goes on for more than a single line of the view"))
    await container.document?.settle()
    #expect(textViews(in: container)[0] === view)
    #if canImport(UIKit)
      #expect(view.selectedRange == selection)
    #else
      #expect(view.selectedRange() == selection)
    #endif
    #expect(container.size(for: width).height > size.height)
    #expect(view.frame.height == container.size(for: width).height)
  }

  #if canImport(UIKit)
    @Test func selectsATableCell() {
      let container = container("| a |\n|---|\n| some text |")
      container.visibleAreaForTests = CGRect(origin: .zero, size: container.size(for: width))
      let table = container.subviews.lazy.compactMap { $0 as? TableSegmentView }.first!
      table.select(row: 1, column: 0)
      let view = textViews(in: container)[0]
      #expect(view.selectedRange == NSRange(location: 0, length: 9))
      #expect(view.frame.minX == 12)
      #expect(table.accessibilityElements?.count == 2)
    }
  #else
    @MainActor @Observable
    final class Model {
      var texts = [Samples.reply, "Short.", "Growing"]
    }

    struct Thread: View {
      let model: Model
      var body: some View {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 10) {
            ForEach(model.texts.indices, id: \.self) { index in
              MarkdownView(model.texts[index], preservesLineBreaks: true)
            }
          }
          .padding(20)
        }
      }
    }

    /// SwiftUI gives a view that grew its new height, and only makes the views it needs.
    @Test func growsInAList() async throws {
      DocumentCache.shared.removeAll()
      let model = Model()
      let host = NSHostingView(rootView: Thread(model: model))
      let window = NSWindow(
        contentRect: CGRect(x: 0, y: 0, width: 393, height: 6000), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = host
      host.layoutSubtreeIfNeeded()
      func containers(in view: NSView) -> [MarkdownContainer] {
        view.subviews.flatMap { ($0 as? MarkdownContainer).map { [$0] } ?? containers(in: $0) }
      }
      try #require(containers(in: host).count == 3)
      for step in 1...8 {
        model.texts[2] += "\n\nParagraph \(step), which is long enough that it takes two lines."
        try await Task.sleep(for: .milliseconds(30))
        host.layoutSubtreeIfNeeded()
      }
      let last = try #require(
        containers(in: host).first { $0.document?.shown?.text == model.texts[2] })
      #expect(last.frame.height == last.document?.height)
      #expect(last.frame.height > 8 * 46)
      #expect(last.frame.width == 353)
      #expect(textViews(in: last).count == 1)
    }
  #endif
}
