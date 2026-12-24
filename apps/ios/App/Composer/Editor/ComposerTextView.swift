import RycoDesign
import RycoPlatform
import RycoRuntime
import UIKit
import UniformTypeIdentifiers

// After the text view of the Expo app's editor module, which is a copy of T3 Code's (MIT, see
// THIRD_PARTY_NOTICES.md).

/// The composer's text field. It owns what is typed; `source` is the text with every chip
/// written out, and offsets into it are in UTF-16 units, as the core counts.
final class ComposerTextView: UITextView {
  /// The text or the caret moved by the reader's hand.
  var onChange: () -> Void = {}
  var onFocus: (Bool) -> Void = { _ in }
  var onSubmit: () -> Void = {}
  /// Images from the pasteboard.
  var onPasteImages: ([ComposerModel.Picked]) -> Void = { _ in }

  var fonts = ComposerEditorFonts(scale: 1) {
    didSet {
      guard fonts != oldValue else { return }
      redraw()
    }
  }
  var placeholder = "" {
    didSet { placeholderLabel.text = placeholder }
  }

  private let placeholderLabel = UILabel()
  private var isReplacing = false
  /// The size or appearance changed while an input method was composing.
  private var needsRedraw = false

  init() {
    super.init(frame: .zero, textContainer: nil)
    delegate = self
    backgroundColor = .clear
    textContainerInset = .zero
    textContainer.lineFragmentPadding = 0
    keyboardDismissMode = .interactive
    alwaysBounceVertical = false
    tintColor = .systemBlue
    accessibilityIdentifier = "composer.text"
    placeholderLabel.isAccessibilityElement = false
    placeholderLabel.numberOfLines = 1
    addSubview(placeholderLabel)
    redraw()
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: Self, _) in
      // A chip is a picture, which does not follow the appearance.
      if !view.drawnChips().isEmpty { view.redraw() }
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    placeholderLabel.frame = CGRect(x: 0, y: 0, width: bounds.width, height: fonts.lineHeight)
  }

  // MARK: The document

  var source: String { source(in: NSRange(location: 0, length: textStorage.length)) }

  /// The selection in `source`.
  var sourceSelection: NSRange {
    let start = sourceOffset(selectedRange.location)
    return NSRange(location: start, length: sourceOffset(NSMaxRange(selectedRange)) - start)
  }

  var isComposing: Bool { markedTextRange != nil }

  /// Takes what an input method is composing as it is.
  func endComposing() {
    if isComposing { unmarkText() }
  }

  override func unmarkText() {
    super.unmarkText()
    didEdit()
  }

  /// Replaces the text, with the caret at `cursor` or where it was. The same text with other chips
  /// changes only those, and nothing while an input method is composing.
  func show(_ text: String, chips: [ComposerChip], cursor: Int? = nil) {
    guard !isComposing else { return }
    let length = (text as NSString).length
    var end = 0
    let chips = chips.filter { chip in
      guard chip.start >= end, chip.end > chip.start, chip.end <= length else { return false }
      end = chip.end
      return true
    }
    let isSame = text == source
    let selection = cursor.map { NSRange(location: $0, length: 0) } ?? sourceSelection
    isReplacing = true
    defer { isReplacing = false }
    if !isSame {
      attributedText = NSAttributedString(string: text, attributes: fonts.attributes)
    }
    guard draw(chips) || !isSame || cursor != nil else { return }
    let start = displayOffset(selection.location)
    let stop = displayOffset(NSMaxRange(selection))
    selectedRange = NSRange(location: start, length: max(0, stop - start))
    restoreTypingAttributes()
    placeholderLabel.isHidden = length > 0
    // SwiftUI asks how tall it is only then.
    invalidateIntrinsicContentSize()
  }

  /// Makes the document show these chips. One that only moved with the text around it is left
  /// alone, and so are undo and dictation, which a changed document starts over.
  private func draw(_ wanted: [ComposerChip]) -> Bool {
    let drawn = drawnChips()
    let stale = drawn.filter { chip in !wanted.contains { $0 == chip.chip } }
    let new = wanted.filter { chip in !drawn.contains { $0.chip == chip } }
    guard !stale.isEmpty || !new.isEmpty else { return false }
    textStorage.beginEditing()
    for chip in stale.reversed() {
      textStorage.replaceCharacters(
        in: NSRange(location: chip.location, length: 1),
        with: NSAttributedString(string: chip.source, attributes: fonts.attributes))
    }
    let source = source as NSString
    for chip in new.reversed() {
      let range = NSRange(location: chip.start, length: chip.end - chip.start)
      let text = source.substring(with: range)
      let attachment = NSMutableAttributedString(
        attachment: ComposerChipAttachment(
          source: text, chip: chip, fonts: fonts, traits: traitCollection))
      attachment.addAttributes(
        fonts.attributes.filter { $0.key != .baselineOffset },
        range: NSRange(location: 0, length: attachment.length))
      // Between two chips that stay, the text is as long as it is written.
      textStorage.replaceCharacters(
        in: NSRange(location: displayOffset(chip.start), length: range.length), with: attachment)
    }
    textStorage.endEditing()
    // Its steps count characters that are not there any more.
    undoManager?.removeAllActions()
    return true
  }

  /// The chips in the document, with where they are now, in it and in `source`.
  private func drawnChips() -> [(chip: ComposerChip, location: Int, source: String)] {
    var chips: [(chip: ComposerChip, location: Int, source: String)] = []
    var hidden = 0
    let all = NSRange(location: 0, length: textStorage.length)
    textStorage.enumerateAttribute(.attachment, in: all) { value, range, _ in
      guard let attachment = value as? ComposerChipAttachment else { return }
      let length = (attachment.source as NSString).length
      let start = range.location + hidden
      hidden += length - 1
      let chip = ComposerChip(
        kind: attachment.chip.kind, start: start, end: start + length, label: attachment.chip.label)
      chips.append((chip, range.location, attachment.source))
    }
    return chips
  }

  /// Draws the same text anew, for another size or appearance.
  private func redraw() {
    placeholderLabel.font = fonts.text
    placeholderLabel.textColor = RycoColorToken.placeholder.platformColor
    needsRedraw = isComposing
    guard !needsRedraw else { return }
    let (text, chips, selection) = (source, drawnChips().map(\.chip), sourceSelection)
    isReplacing = true
    attributedText = NSAttributedString(string: text, attributes: fonts.attributes)
    isReplacing = false
    show(text, chips: chips, cursor: selection.location)
    setNeedsLayout()
  }

  private func source(in range: NSRange) -> String {
    var source = ""
    let text = textStorage.string as NSString
    textStorage.enumerateAttribute(.attachment, in: range) { value, range, _ in
      source += (value as? ComposerChipAttachment)?.source ?? text.substring(with: range)
    }
    return source
  }

  private func sourceOffset(_ offset: Int) -> Int {
    (source(in: NSRange(location: 0, length: min(offset, textStorage.length))) as NSString).length
  }

  private func displayOffset(_ offset: Int) -> Int {
    var hidden = 0
    for (chip, _, _) in drawnChips() where chip.start < offset {
      // Inside a chip counts as behind it.
      hidden += min(offset, chip.end) - chip.start - 1
    }
    return min(max(0, offset - hidden), textStorage.length)
  }

  private func restoreTypingAttributes() {
    if !isComposing { typingAttributes = fonts.attributes }
  }

  private func didEdit() {
    guard !isReplacing else { return }
    placeholderLabel.isHidden = textStorage.length > 0
    invalidateIntrinsicContentSize()
    if needsRedraw, !isComposing { redraw() }
    onChange()
  }

  // MARK: Keys

  override var keyCommands: [UIKeyCommand]? {
    let own = [
      command("Send Message", [], #selector(submitMessage)),
      command("Send Message", .command, #selector(submitMessage)),
      command("New Line", .shift, #selector(insertNewLine)),
    ]
    // Return belongs to the input method while it is composing.
    return (super.keyCommands ?? []) + (isComposing ? [] : own)
  }

  private func command(
    _ title: String, _ modifiers: UIKeyModifierFlags, _ action: Selector
  ) -> UIKeyCommand {
    let command = UIKeyCommand(input: "\r", modifierFlags: modifiers, action: action)
    command.discoverabilityTitle = title
    command.wantsPriorityOverSystemBehavior = true
    return command
  }

  @objc private func submitMessage() { if !isComposing { onSubmit() } }
  @objc private func insertNewLine() { if !isComposing { insertText("\n") } }

  override func deleteBackward() {
    let range = selectedRange
    if range.length == 0, range.location > 0,
      textStorage.attribute(.attachment, at: range.location - 1, effectiveRange: nil)
        is ComposerChipAttachment,
      let end = position(from: beginningOfDocument, offset: range.location),
      let start = position(from: end, offset: -1),
      let chip = textRange(from: start, to: end)
    {
      replace(chip, withText: "")
      return
    }
    super.deleteBackward()
  }

  // MARK: The pasteboard

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)), UIPasteboard.general.hasImages { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    let images = UIPasteboard.general.itemProviders.filter { $0.canLoadObject(ofClass: UIImage.self) }
    guard !images.isEmpty else { return super.paste(sender) }
    onPasteImages(
      images.map { image in
        ComposerModel.Picked("pasted-image") { store in
          guard let file = await Self.file(of: image) else {
            throw AttachmentStoreError.unreadable(name: "pasted-image")
          }
          return try await store.add(file.data, name: file.name)
        }
      })
  }

  /// The image's own bytes where a message can carry them, else as a PNG.
  private static func file(of provider: NSItemProvider) async -> (data: Data, name: String)? {
    for type in [UTType.png, .jpeg, .gif, .webP] {
      guard provider.hasItemConformingToTypeIdentifier(type.identifier) else { continue }
      let data = await withCheckedContinuation { continuation in
        _ = provider.loadDataRepresentation(for: type) { data, _ in
          continuation.resume(returning: data)
        }
      }
      if let data {
        return (data, "pasted-image.\(type.preferredFilenameExtension ?? "png")")
      }
    }
    let image = await withCheckedContinuation { continuation in
      _ = provider.loadObject(ofClass: UIImage.self) { image, _ in
        continuation.resume(returning: (image as? UIImage)?.pngData())
      }
    }
    return image.map { ($0, "pasted-image.png") }
  }

  override func copy(_ sender: Any?) {
    if selectedRange.length > 0 { UIPasteboard.general.string = source(in: selectedRange) }
  }

  override func cut(_ sender: Any?) {
    guard selectedRange.length > 0, let range = selectedTextRange else { return }
    copy(sender)
    replace(range, withText: "")
  }
}

extension ComposerTextView: UITextViewDelegate {
  func textViewDidChange(_ textView: UITextView) { didEdit() }

  func textViewDidChangeSelection(_ textView: UITextView) {
    guard !isReplacing else { return }
    restoreTypingAttributes()
    onChange()
  }

  func textView(
    _ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String
  ) -> Bool {
    restoreTypingAttributes()
    return true
  }

  func textViewDidBeginEditing(_ textView: UITextView) { onFocus(true) }
  func textViewDidEndEditing(_ textView: UITextView) { onFocus(false) }
}
