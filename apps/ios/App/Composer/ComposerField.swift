import Observation
import RycoRuntime
import SwiftUI

/// What the text field holds. The field is a `UITextView`, so typing never waits for a redraw or
/// for the core; this mirrors it for the views around it and is the way to change it from outside.
@MainActor @Observable final class ComposerField {
  private(set) var text = ""
  private(set) var isFocused = false
  /// In UTF-16 units; nil while text is selected or the field is not being written in.
  @ObservationIgnored private(set) var caret: Int?
  /// Where text goes in, also while the field has lost its focus to a menu.
  @ObservationIgnored private var insertion = NSRange(location: 0, length: 0)
  @ObservationIgnored private var chips: [ComposerChip] = []
  /// Chips to draw once the input method is done, if the text is still the one they are for.
  @ObservationIgnored private var waitingChips: (chips: [ComposerChip], text: String)?
  @ObservationIgnored private weak var view: ComposerTextView?
  @ObservationIgnored private var wantsFocus = false

  /// The reader typed or moved the caret.
  @ObservationIgnored var onEdit: (_ textChanged: Bool) -> Void = { _ in }
  @ObservationIgnored var onFocus: () -> Void = {}
  @ObservationIgnored var onSubmit: () -> Void = {}
  @ObservationIgnored var onPasteImages: ([ComposerModel.Picked]) -> Void = { _ in }

  func attach(_ view: ComposerTextView) {
    self.view = view
    view.show(text, chips: chips)
    view.onChange = { [weak self] in self?.didEdit() }
    view.onFocus = { [weak self] in self?.didFocus($0) }
    view.onSubmit = { [weak self] in self?.onSubmit() }
    view.onPasteImages = { [weak self] in self?.onPasteImages($0) }
    if wantsFocus { focus() }
  }

  func focus() {
    // A field that is not on screen yet takes the focus once it is.
    wantsFocus = view?.window == nil
    guard let view, !wantsFocus else {
      Task { if wantsFocus, view?.window != nil { focus() } }
      return
    }
    view.becomeFirstResponder()
  }

  /// What is selected, or the caret, also while the field is not being written in.
  var selection: NSRange { insertion }

  /// The language of the keyboard; nil without one.
  var keyboardLanguage: String? {
    isFocused ? view?.textInputMode?.primaryLanguage : nil
  }

  func resignFocus() { view?.resignFirstResponder() }

  /// An input method is at work on part of the text. Replacing it now would throw that away.
  var isComposing: Bool { view?.isComposing == true }

  /// Takes what an input method is composing as it is.
  func endComposing() { view?.endComposing() }

  /// Replaces the text. Without a caret it goes to the end. What an input method is composing is
  /// taken as it is first, so only what the reader asks for may come here while it does.
  func show(_ text: String, cursor: Int? = nil) {
    endComposing()
    chips = []
    let cursor = cursor ?? (text as NSString).length
    insertion = NSRange(location: cursor, length: 0)
    if isFocused { caret = cursor }
    view?.show(text, chips: [], cursor: cursor)
    if self.text != text { self.text = text }
    onEdit(true)
  }

  /// Draws these chips, unless the text they were found in is not there any more.
  func draw(_ chips: [ComposerChip], in text: String) {
    guard text == self.text else { return }
    if isComposing {
      waitingChips = (chips, text)
      return
    }
    self.chips = chips
    view?.show(text, chips: chips)
  }

  /// Puts `/` or `@` at the caret, apart from the word before it.
  func insertTrigger(_ trigger: String) {
    let text = text as NSString
    let before = text.substring(to: min(insertion.location, text.length))
    let lead = before.last.map { $0.isWhitespace } ?? true ? "" : " "
    let after = text.substring(from: min(NSMaxRange(insertion), text.length))
    let head = before + lead + trigger
    focus()
    show(head + after, cursor: (head as NSString).length)
  }

  private func didEdit() {
    guard let view else { return }
    let text = view.source
    insertion = view.sourceSelection
    caret = insertion.length == 0 && view.isFirstResponder ? insertion.location : nil
    let changed = text != self.text
    if changed { self.text = text }
    onEdit(changed)
    if !view.isComposing, let waiting = waitingChips {
      waitingChips = nil
      draw(waiting.chips, in: waiting.text)
    }
  }

  private func didFocus(_ focused: Bool) {
    isFocused = focused
    caret = focused && insertion.length == 0 ? insertion.location : nil
    onEdit(false)
    if focused { onFocus() }
  }
}
