import RycoDesign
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
  /// Images from the pasteboard, as files' bytes with a name.
  var onPasteImages: ([(data: Data, name: String)]) -> Void = { _ in }
  /// Keeps the keyboard and the text, and takes no typing: a send decides whether the text stays.
  var isHeld = false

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
  private var chips: [ComposerChip] = []
  private var isReplacing = false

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
      if !view.chips.isEmpty { view.redraw() }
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

  /// Replaces the text, with the caret at `cursor` or where it was.
  func show(_ text: String, chips: [ComposerChip], cursor: Int? = nil) {
    guard text != source || chips != self.chips || cursor != nil else { return }
    let selection = cursor.map { NSRange(location: $0, length: 0) } ?? sourceSelection
    isReplacing = true
    defer { isReplacing = false }
    self.chips = chips
    let document = NSMutableAttributedString()
    let source = text as NSString
    var drawn: [ComposerChip] = []
    var end = 0
    for chip in chips where chip.start >= end && chip.end > chip.start && chip.end <= source.length {
      append(source.substring(with: NSRange(location: end, length: chip.start - end)), to: document)
      let range = NSRange(location: chip.start, length: chip.end - chip.start)
      let attachment = NSMutableAttributedString(
        attachment: ComposerChipAttachment(
          source: source.substring(with: range), chip: chip, fonts: fonts, traits: traitCollection))
      attachment.addAttributes(
        fonts.attributes.filter { $0.key != .baselineOffset },
        range: NSRange(location: 0, length: attachment.length))
      document.append(attachment)
      drawn.append(chip)
      end = chip.end
    }
    append(source.substring(from: end), to: document)
    attributedText = document
    let start = displayOffset(selection.location, chips: drawn, length: document.length)
    let stop = displayOffset(NSMaxRange(selection), chips: drawn, length: document.length)
    selectedRange = NSRange(location: start, length: max(0, stop - start))
    restoreTypingAttributes()
    placeholderLabel.isHidden = document.length > 0
    // SwiftUI asks how tall it is only then.
    invalidateIntrinsicContentSize()
  }

  /// Draws the same text anew, for another size or appearance.
  private func redraw() {
    placeholderLabel.font = fonts.text
    placeholderLabel.textColor = RycoColorToken.placeholder.platformColor
    let (text, chips) = (source, chips)
    self.chips = []
    show(text, chips: chips, cursor: sourceSelection.location)
    setNeedsLayout()
  }

  private func append(_ text: String, to document: NSMutableAttributedString) {
    document.append(NSAttributedString(string: text, attributes: fonts.attributes))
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

  private func displayOffset(_ offset: Int, chips: [ComposerChip], length: Int) -> Int {
    var hidden = 0
    for chip in chips where chip.start < offset {
      // Inside a chip counts as behind it.
      hidden += min(offset, chip.end) - chip.start - 1
    }
    return min(max(0, offset - hidden), length)
  }

  private func restoreTypingAttributes() {
    if !isComposing { typingAttributes = fonts.attributes }
  }

  private func didEdit() {
    guard !isReplacing else { return }
    placeholderLabel.isHidden = textStorage.length > 0
    invalidateIntrinsicContentSize()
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
    if range.length == 0, range.location > 0, !isHeld,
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
    if action == #selector(paste(_:)), !isHeld, UIPasteboard.general.hasImages { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    let images = UIPasteboard.general.itemProviders.filter { $0.canLoadObject(ofClass: UIImage.self) }
    guard !images.isEmpty else { return super.paste(sender) }
    Task {
      var files: [(data: Data, name: String)] = []
      for image in images { if let file = await Self.file(of: image) { files.append(file) } }
      if !files.isEmpty { onPasteImages(files) }
    }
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
    guard selectedRange.length > 0, !isHeld, let range = selectedTextRange else { return }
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
    return !isHeld
  }

  func textViewDidBeginEditing(_ textView: UITextView) { onFocus(true) }
  func textViewDidEndEditing(_ textView: UITextView) { onFocus(false) }
}
