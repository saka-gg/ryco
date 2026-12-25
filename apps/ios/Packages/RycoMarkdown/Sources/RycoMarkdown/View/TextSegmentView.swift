import SwiftUI

/// Selectable text over a finished layout.
final class MarkdownTextView: PlatformTextView {
  private let block: TextBlock
  private let open: (@MainActor (MarkdownLink) -> Void)?

  init(_ block: TextBlock, open: (@MainActor (MarkdownLink) -> Void)?) {
    self.block = block
    self.open = open
    super.init(frame: CGRect(origin: .zero, size: block.size), textContainer: block.container)
    isEditable = false
    isSelectable = true
    delegate = self
    // The text has its colors already.
    linkTextAttributes = [:]
    #if canImport(UIKit)
      isScrollEnabled = false
      textContainerInset = .zero
      backgroundColor = nil
      contentInsetAdjustmentBehavior = .never
      // The app has its own reading sizes, and Dynamic Type is part of them already.
      adjustsFontForContentSizeCategory = false
      textDragDelegate = self
    #else
      drawsBackground = false
      textContainerInset = .zero
      isHorizontallyResizable = false
      isVerticallyResizable = false
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  /// Lets the text go, so another view may show it later.
  func release() {
    delegate = nil
    removeFromSuperview()
    #if !canImport(UIKit)
      block.container.textView = nil
    #endif
  }

  #if canImport(UIKit)
    /// What the menu's Share, Look Up and Translate take.
    override func text(in range: UITextRange) -> String? {
      super.text(in: range)?.replacing("\u{fffc}\u{00a0}", with: "")
        .replacing(String(LineBreaks.mark), with: "")
    }
  #endif

  /// Without the icons, which other apps would show as an empty box.
  override func copy(_ sender: Any?) {
    #if canImport(UIKit)
      let range = selectedRange
      guard range.length > 0 else { return }
      UIPasteboard.general.string = textStorage.attributedSubstring(from: range).plainText
    #else
      let range = selectedRange()
      guard range.length > 0, let textStorage else { return }
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(
        textStorage.attributedSubstring(from: range).plainText, forType: .string)
    #endif
  }
}

#if canImport(UIKit)
  extension MarkdownTextView: UITextDragDelegate {
    /// Selected text leaves as it is copied.
    func textDraggableView(
      _ view: UIView & UITextDraggable, itemsForDrag request: UITextDragRequest
    ) -> [UIDragItem] {
      guard request.isSelected, let text = text(in: request.dragRange) else {
        return request.suggestedItems
      }
      return [UIDragItem(itemProvider: NSItemProvider(object: text as NSString))]
    }
  }

  extension MarkdownTextView: UITextViewDelegate {
    func textView(
      _ textView: UITextView, primaryActionFor item: UITextItem, defaultAction: UIAction
    ) -> UIAction? {
      guard let link = textStorage.markdownLink(at: item.range.location) else { return nil }
      return UIAction { [open] _ in open?(link) }
    }

    func textView(
      _ textView: UITextView, menuConfigurationFor item: UITextItem, defaultMenu: UIMenu
    ) -> UITextItem.MenuConfiguration? {
      guard let link = textStorage.markdownLink(at: item.range.location) else { return nil }
      // The default menu would load a preview of the page.
      return UITextItem.MenuConfiguration(preview: nil, menu: link.menu { [open] in open?(link) })
    }
  }

  extension MarkdownLink {
    @MainActor
    func menu(open: @escaping () -> Void) -> UIMenu {
      let isFile = if case .file = self { true } else { false }
      return UIMenu(title: text, children: [
        UIAction(
          title: isFile ? "Open File" : "Open Link",
          image: UIImage(systemName: isFile ? "doc.text" : "safari")
        ) { _ in open() },
        UIAction(
          title: isFile ? "Copy Path" : "Copy Link", image: UIImage(systemName: "doc.on.doc")
        ) { _ in UIPasteboard.general.string = text },
      ])
    }
  }
#else
  extension MarkdownTextView: NSTextViewDelegate {
    func textView(_ textView: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
      guard let link = textStorage?.markdownLink(at: index) else { return false }
      open?(link)
      return true
    }
  }
#endif

/// The paragraphs between two code blocks, tables or images.
final class TextSegmentView: PlatformView, SegmentView {
  private let textView: MarkdownTextView

  init(_ block: TextBlock, open: @escaping @MainActor (MarkdownLink) -> Void) {
    textView = MarkdownTextView(block, open: open)
    super.init(frame: textView.frame)
    addSubview(textView)
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func update(_ segment: Segment, frame: CGRect, visible: CGRect) {
    move(to: frame)
    textView.move(to: CGRect(origin: .zero, size: frame.size))
  }

  func detach() {
    textView.release()
    removeFromSuperview()
  }

  #if !canImport(UIKit)
    override var isFlipped: Bool { true }
  #endif
}
