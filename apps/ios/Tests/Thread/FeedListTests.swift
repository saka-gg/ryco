import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The list on a real window, with rows whose true heights are never what it was told to expect.
@MainActor final class FeedListTests {
  @Observable final class Rows { var heights: [RowID: CGFloat] = [:] }

  private let window: UIWindow
  private let list = FeedListView()
  private let rows = Rows()
  private var ids: [RowID] = []

  init() throws {
    let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 400, height: 800)
    window.rootViewController = UIViewController()
    window.isHidden = false
    list.frame = window.bounds
    let rows = rows
    list.content = { id in AnyView(Row(id: id, rows: rows)) }
    window.addSubview(list)
    list.setInsets(top: 100, bottom: 60)
  }

  deinit { MainActor.assumeIsolated { window.isHidden = true } }

  private struct Row: View {
    let id: RowID
    let rows: Rows
    var body: some View { Color.gray.frame(height: rows.heights[id] ?? 50) }
  }

  /// Shows rows `first` to `last`, 30 to 170 points high and all expected to be 100.
  private func show(_ first: Int, _ last: Int) async {
    ids = (first...last).map { RowID("\($0)") }
    for (id, index) in zip(ids, first...last) where rows.heights[id] == nil {
      rows.heights[id] = CGFloat(30 + (index * 37) % 140)
    }
    list.show(ids, leadingRows: 0) { _ in 100 }
    await settle()
  }

  private func settle() async {
    for _ in 0..<4 {
      window.layoutIfNeeded()
      try? await Task.sleep(for: .milliseconds(20))
    }
  }

  private var endOffset: CGFloat {
    max(-100, list.contentSize.height + 60 - list.bounds.height)
  }

  /// Where rows are on screen, by id.
  private var onScreen: [String: CGFloat] {
    Dictionary(
      uniqueKeysWithValues: list.indexPathsForVisibleItems.compactMap { path in
        list.cellForItem(at: path).map {
          (ids[path.item].string, $0.frame.minY - list.contentOffset.y)
        }
      })
  }

  /// Rows lie one under the other, each as high as it is.
  private func expectNoGaps(_ location: SourceLocation = #_sourceLocation) {
    let paths = list.indexPathsForVisibleItems.sorted()
    for (path, next) in zip(paths, paths.dropFirst()) {
      guard let cell = list.cellForItem(at: path), let below = list.cellForItem(at: next)
      else { continue }
      #expect(abs(cell.frame.maxY - below.frame.minY) < 1, sourceLocation: location)
      #expect(
        abs(cell.frame.height - rows.heights[ids[path.item]]!) < 1, sourceLocation: location)
    }
  }

  private func readBack(by distance: CGFloat) async {
    list.scrollViewWillBeginDragging(list)
    list.contentOffset.y -= distance
    list.scrollViewDidEndDragging(list, willDecelerate: false)
    await settle()
  }

  @Test func opensAtTheEnd() async {
    await show(1, 100)
    #expect(abs(list.contentOffset.y - endOffset) < 1)
    #expect(onScreen["100"] != nil)
    expectNoGaps()
  }

  @Test func aShortChatLiesAtTheBottom() async {
    await show(1, 2)
    let bottom = onScreen["2"]! + rows.heights["2"]!
    #expect(abs(bottom - 740) < 1)
  }

  @Test func staysAtAnEndThatGrows() async {
    await show(1, 100)
    for _ in 0..<5 {
      rows.heights["100"]! += 40
      await settle()
      #expect(abs(list.contentOffset.y - endOffset) < 1)
    }
    await show(1, 101)
    #expect(abs(list.contentOffset.y - endOffset) < 1)
    #expect(onScreen["101"] != nil)
  }

  @Test func staysAtTheEndWhenTheComposerGrows() async {
    await show(1, 100)
    list.setInsets(top: 100, bottom: 400)
    await settle()
    #expect(abs(list.contentOffset.y - (list.contentSize.height + 400 - 800)) < 1)
  }

  @Test func holdsStillForAReaderWhileTheEndGrows() async {
    await show(1, 100)
    await readBack(by: 300)
    #expect(!list.follow.isFollowing)
    let before = onScreen
    rows.heights["100"]! += 500
    await settle()
    await show(1, 103)
    for (id, y) in onScreen { if let was = before[id] { #expect(abs(was - y) < 1, "\(id)") } }
    #expect(!Set(before.keys).isDisjoint(with: onScreen.keys))
  }

  @Test func holdsStillWhenOlderRowsArrive() async {
    await show(200, 300)
    await readBack(by: 2000)
    for first in [170, 140, 110] {
      let before = onScreen
      await show(first, 300)
      let after = onScreen
      #expect(before.count > 2)
      for (id, y) in before { #expect(abs((after[id] ?? .infinity) - y) < 1, "\(id)") }
      expectNoGaps()
    }
  }

  @Test func holdsStillWhenOlderRowsArriveAtTheVeryTop() async {
    await show(200, 300)
    await readBack(by: 100_000)
    list.contentOffset.y = -100
    await settle()
    let before = onScreen
    #expect(before["200"] != nil)
    await show(170, 300)
    let after = onScreen
    for (id, y) in before { #expect(abs((after[id] ?? .infinity) - y) < 1, "\(id)") }
  }

  @Test func readingBackMovesOnlyAsFarAsTheReaderDid() async {
    await show(1, 300)
    await readBack(by: 100)
    for _ in 0..<60 {
      let before = onScreen
      list.contentOffset.y -= 150
      await settle()
      let common = onScreen.compactMap { id, y in before[id].map { y - $0 } }
      #expect(!common.isEmpty)
      for moved in common { #expect(abs(moved - 150) < 1) }
      expectNoGaps()
    }
  }

  @Test func asksForOlderRowsOncePerPage() async {
    var asked = 0
    list.onReachStart = { _ in
      asked += 1
      return true
    }
    await show(200, 300)
    #expect(asked == 0)
    await readBack(by: 100_000)
    list.contentOffset.y = -100
    await settle()
    list.contentOffset.y = -60
    await settle()
    #expect(asked == 1)
    await show(170, 300)
    list.contentOffset.y = -100
    await settle()
    #expect(asked == 2)
  }

  @Test func asksForOlderRowsWhenTheFirstDoNotFillTheScreen() async {
    var asked = 0
    list.onReachStart = { _ in
      asked += 1
      return true
    }
    await show(298, 300)
    #expect(asked == 1)
    // A page that failed is asked for again by the reader, not by the next layout.
    list.askAgain()
    list.setNeedsLayout()
    await settle()
    #expect(asked == 1)
    await readBack(by: 10)
    await settle()
    #expect(asked == 2)
  }

  @Test func holdsStillWhenABannerAppears() async {
    await show(1, 100)
    await readBack(by: 500)
    let before = onScreen
    list.setInsets(top: 180, bottom: 60)
    await settle()
    for (id, y) in onScreen { if let was = before[id] { #expect(abs(was - y) < 1, "\(id)") } }
  }

  @Test func goesToARowAndStaysThere() async {
    await show(1, 300)
    list.scroll(to: "150")
    await settle()
    // A third down what is left of the screen between the header and the composer.
    #expect(abs(onScreen["150"]! - (100 + 640 * 0.3)) < 1)
    #expect(!list.follow.isFollowing)
    rows.heights["300"]! += 300
    await settle()
    #expect(abs(onScreen["150"]! - (100 + 640 * 0.3)) < 1)
  }

  @Test func jumpsBackToTheEndAndFollows() async {
    await show(1, 300)
    await readBack(by: 5000)
    list.jumpToLatest()
    try? await Task.sleep(for: .seconds(1))
    await settle()
    #expect(abs(list.contentOffset.y - endOffset) < 1)
    #expect(list.follow.isFollowing)
    rows.heights["300"]! += 100
    await settle()
    #expect(abs(list.contentOffset.y - endOffset) < 1)
  }

  /// VoiceOver scrolls with an animation, whose first steps are smaller than a point.
  @Test func aPageBackWithVoiceOverIsNotPulledToTheEnd() async {
    await show(1, 100)
    let end = list.contentOffset.y
    _ = list.accessibilityScroll(.up)
    for step in [0.3, 0.9, 5, 40] {
      list.contentOffset.y = end - step
      await settle()
      #expect(abs(list.contentOffset.y - (end - step)) < 1, "after \(step)")
    }
    #expect(!list.follow.isFollowing)
    // Back at the very end it follows again.
    list.contentOffset.y = endOffset
    await settle()
    #expect(list.follow.isFollowing)
  }

  @Test func aPageForwardAtTheEndKeepsFollowing() async {
    await show(1, 100)
    _ = list.accessibilityScroll(.down)
    await settle()
    await show(1, 101)
    #expect(list.follow.isFollowing)
    #expect(abs(list.contentOffset.y - endOffset) < 1)
  }

  @Test func followsAgainWhenAJumpWasCutShort() async {
    await show(1, 300)
    await readBack(by: 3000)
    list.jumpToLatest()
    list.removeFromSuperview()
    await settle()
    window.addSubview(list)
    await settle()
    rows.heights["300"]! += 400
    await settle()
    #expect(abs(list.contentOffset.y - endOffset) < 1)
  }

  @Test func holdsStillWhenOlderRowsArriveWhileItIsAway() async {
    await show(200, 300)
    await readBack(by: 2000)
    let before = onScreen
    list.removeFromSuperview()
    await show(170, 300)
    window.addSubview(list)
    await settle()
    let after = onScreen
    for (id, y) in before { #expect(abs((after[id] ?? .infinity) - y) < 1, "\(id)") }
    expectNoGaps()
  }

  /// Replies are laid out off the main thread, so a row can learn its height after it is on screen.
  @Test func givesRepliesTheHeightTheyNeed() async {
    let texts = [
      "A short line.",
      String(repeating: "A longer paragraph that takes several lines on a phone. ", count: 5),
      "A list:\n\n- first **bold** entry\n- second\n- third\n",
      "Some code:\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n",
      "A table:\n\n| Name | Value |\n| --- | --- |\n| one | 1 |\n",
    ]
    let view = { (index: Int) in
      MarkdownView("Part \(index). " + texts[index % texts.count], preservesLineBreaks: true)
        .padding(20)
    }
    list.content = { id in AnyView(view(Int(id.string)!)) }
    ids = (1...60).map { RowID("\($0)") }
    list.show(ids, leadingRows: 0) { _ in 100 }
    for step in 0..<20 {
      try? await Task.sleep(for: .milliseconds(100))
      if step > 5 { list.contentOffset.y -= 200 }
    }
    await settle()
    for path in list.indexPathsForVisibleItems {
      let needed = UIHostingController(rootView: view(path.item + 1))
        .sizeThatFits(in: CGSize(width: 400, height: CGFloat.infinity)).height
      let height = list.cellForItem(at: path)!.frame.height
      #expect(abs(height - needed) < 1, "row \(path.item + 1): \(height) instead of \(needed)")
    }
  }
}
