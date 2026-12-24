import RycoRuntime
import Testing
import UIKit

@testable import Ryco

@MainActor @Suite struct ComposerShrinkTests {
  private func shrink(from start: CGFloat = 800, left: CGFloat = 200) -> ComposerShrink {
    let shrink = ComposerShrink()
    shrink.height = 120
    shrink.didScroll(to: start, distanceFromEnd: left, byReader: true)
    return shrink
  }

  @Test func scrollingBackShrinksItAndTheEndBringsItBack() {
    let shrink = shrink()
    #expect(!shrink.isShrunk)
    shrink.didScroll(to: 790, distanceFromEnd: 210, byReader: true)
    #expect(shrink.isShrunk)
    // Reading on does not bring it back before the end.
    shrink.didScroll(to: 900, distanceFromEnd: 100, byReader: true)
    #expect(shrink.isShrunk)
    shrink.didScroll(to: 960, distanceFromEnd: 40, byReader: true)
    #expect(!shrink.isShrunk)
  }

  @Test func aMessageThatMovesTheChatDoesNotShrinkIt() {
    let shrink = shrink()
    shrink.didScroll(to: 700, distanceFromEnd: 300, byReader: false)
    #expect(!shrink.isShrunk)
  }

  /// The list gains the composer's height, which must not bring the end back into reach.
  @Test func nearTheEndItStays() {
    let shrink = shrink(left: 150)
    shrink.didScroll(to: 790, distanceFromEnd: 184, byReader: true)
    #expect(!shrink.isShrunk)
    shrink.didScroll(to: 780, distanceFromEnd: 185, byReader: true)
    #expect(shrink.isShrunk)
  }

  @Test func whileItIsUsedItStays() {
    let shrink = shrink()
    shrink.didScroll(to: 700, distanceFromEnd: 300, byReader: true)
    shrink.isHeld = true
    #expect(!shrink.isShrunk)
    shrink.didScroll(to: 600, distanceFromEnd: 400, byReader: true)
    #expect(!shrink.isShrunk)
  }
}

@MainActor @Suite struct ComposerTextViewTests {
  private let text = "Read @src/a.ts now 🙂 ok"
  private let chip = ComposerChip(kind: .file, start: 5, end: 14, label: "a.ts")

  private func view(caret: Int? = nil) -> ComposerTextView {
    let view = ComposerTextView()
    view.show(text, chips: [chip], cursor: caret)
    return view
  }

  @Test func aChipIsOneCharacterThatStandsForItsText() {
    let view = view()
    #expect(view.textStorage.length == (text as NSString).length - 8)
    #expect(view.source == text)
  }

  @Test(arguments: [0, 5, 14, 15, 20, 24]) func theCaretKeepsItsPlaceInTheText(offset: Int) {
    let view = view(caret: offset)
    #expect(view.sourceSelection == NSRange(location: offset, length: 0))
  }

  @Test func deletingBehindAChipTakesAllOfIt() {
    let view = view(caret: 14)
    view.deleteBackward()
    #expect(view.source == "Read  now 🙂 ok")
  }

  @Test func typingGoesAroundAChip() {
    let view = view(caret: 14)
    view.insertText("!")
    #expect(view.source == "Read @src/a.ts! now 🙂 ok")
    #expect(view.sourceSelection.location == 15)
  }

  @Test func aHeldFieldTakesNothing() {
    let view = view(caret: 14)
    view.isHeld = true
    #expect(
      !view.textView(view, shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "a"))
  }
}
