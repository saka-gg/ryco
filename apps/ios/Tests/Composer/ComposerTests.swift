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

  /// Typing in front of a chip moves it: the document, and with it undo, stays as it is.
  @Test func aChipThatOnlyMovedIsLeftAlone() throws {
    let view = view(caret: 0)
    let drawn = try #require(view.textStorage.attribute(.attachment, at: 5, effectiveRange: nil))
    view.insertText("+")
    view.show(
      "+" + text, chips: [ComposerChip(kind: .file, start: 6, end: 15, label: "a.ts")])
    let moved = view.textStorage.attribute(.attachment, at: 6, effectiveRange: nil)
    #expect(moved as AnyObject === drawn as AnyObject)
    #expect(view.sourceSelection == NSRange(location: 1, length: 0))
    #expect(view.undoManager == nil || view.undoManager?.canUndo == true)
  }

  @Test func chipsComeAndGoWithoutTheTextAroundThem() {
    let view = view(caret: 20)
    let first = ComposerChip(kind: .skill, start: 0, end: 4, label: "Read")
    view.show(text, chips: [first, chip])
    #expect(view.source == text)
    #expect(view.textStorage.length == (text as NSString).length - 8 - 3)
    #expect(view.sourceSelection == NSRange(location: 20, length: 0))
    view.show(text, chips: [first])
    #expect(view.source == text)
    #expect(view.textStorage.length == (text as NSString).length - 3)
    view.show(text, chips: [])
    #expect(view.textStorage.string == text)
    #expect(view.sourceSelection == NSRange(location: 20, length: 0))
  }

  /// Replacing the text would throw away what the input method holds.
  @Test func nothingIsReplacedWhileAnInputMethodComposes() throws {
    let field = ComposerField()
    let view = ComposerTextView()
    let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let window = UIWindow(windowScene: scene)
    window.addSubview(view)
    window.isHidden = false
    defer { window.isHidden = true }
    field.attach(view)
    view.becomeFirstResponder()
    view.insertText("Say ")
    view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0))
    #expect(field.isComposing)
    let chip = ComposerChip(kind: .skill, start: 0, end: 3, label: "Say")
    field.draw([chip], in: "Say に")
    view.show("Other", chips: [])
    view.fonts = ComposerEditorFonts(scale: 2)
    #expect(field.isComposing)
    #expect(view.textStorage.string == "Say に")

    // Both come when it is done.
    view.unmarkText()
    #expect(!field.isComposing)
    #expect(field.text == "Say に")
    #expect(view.source == "Say に")
    #expect(view.textStorage.length == 3)
    #expect((view.textStorage.attribute(.font, at: 1, effectiveRange: nil) as? UIFont)?.pointSize == 28)
  }
}
