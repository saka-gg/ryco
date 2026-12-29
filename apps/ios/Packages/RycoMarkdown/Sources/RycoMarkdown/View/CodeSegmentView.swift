import RycoDesign
import SwiftUI

/// A code block: its language, a copy button, and the code, which scrolls sideways.
final class CodeSegmentView: CardView, SegmentView {
  private var block: CodeBlock
  private let label = CodeLabel()
  private let divider = ColorView(.mdHr)
  private let scroll = SidewaysScrollView(FlippedView())
  private var copyButton: PlatformView?
  private var copyLanguage: String?
  /// By part of the block.
  private var textViews: [Int: (block: TextBlock, view: MarkdownTextView)] = [:]

  init(_ block: CodeBlock) {
    self.block = block
    super.init(fill: .cardAlt, border: .mdHr, radius: 10)
    addSubview(label)
    addSubview(divider)
    addSubview(scroll)
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func update(_ segment: Segment, frame: CGRect, visible: CGRect) {
    guard case .code(let block) = segment.content else { return }
    if block.language != copyLanguage {
      // The button is named after the language, which may still have been arriving.
      copyButton?.removeFromSuperview()
      copyButton = nil
    }
    self.block = block
    move(to: frame)
    let header = block.headerHeight
    label.show(block)
    label.move(to: CGRect(x: 14, y: 1, width: max(0, frame.width - 14 - 46), height: header))
    showCopyButton(CGRect(x: frame.width - 41, y: 1 + (header - 34) / 2, width: 34, height: 34))
    divider.move(to: CGRect(x: 0, y: header, width: frame.width, height: 1))

    let text = block.textSize
    let padding = CodeBlock.padding
    let content = CGSize(
      width: max(frame.width, text.width + 2 * padding.width),
      height: text.height + 2 * padding.height)
    scroll.layOut(
      CGRect(x: 0, y: header + 1, width: frame.width, height: content.height),
      contentSize: content)

    let top = frame.minY + header + 1 + padding.height
    var y: CGFloat = 0
    for (index, part) in block.parts.enumerated() {
      let isVisible = top + y <= visible.maxY && top + y + part.size.height >= visible.minY
      if let shown = textViews[index], shown.block !== part || !isVisible {
        shown.view.release()
        textViews[index] = nil
      }
      if isVisible {
        let view: MarkdownTextView
        if let shown = textViews[index] {
          view = shown.view
        } else {
          view = MarkdownTextView(part, open: nil)
          textViews[index] = (part, view)
          scroll.content.addSubview(view)
        }
        view.move(
          to: CGRect(
            x: padding.width, y: padding.height + y,
            width: max(part.size.width + 1, frame.width - 2 * padding.width),
            height: part.size.height))
      }
      y += part.size.height
    }
    for index in textViews.keys where index >= block.parts.count {
      textViews.removeValue(forKey: index)?.view.release()
    }
  }

  func reveal(_ rect: CGRect) { scroll.reveal(rect) }

  func detach() {
    for shown in textViews.values { shown.view.release() }
    textViews = [:]
    removeFromSuperview()
  }

  private func showCopyButton(_ frame: CGRect) {
    if copyButton == nil {
      copyLanguage = block.language
      var appearance = RycoCopyButton.Appearance()
      appearance.tint = .ryco.foregroundMuted
      appearance.copiedTint = .ryco.mdLink
      appearance.background = .ryco.mdCodeBg
      appearance.border = .ryco.mdHr
      appearance.iconSize = 14
      appearance.size = 34
      // Reads the code when tapped, since it may have grown since the button was made.
      let button = RycoCopyButton(
        block.language.map { "Copy \($0.lowercased()) code" } ?? "Copy code", appearance: appearance
      ) { [weak self] in self?.block.text ?? "" }
      #if canImport(UIKit)
        let view = UIHostingConfiguration { button }.margins(.all, 0).makeContentView()
      #else
        let view = NSHostingView(rootView: button)
      #endif
      copyButton = view
      addSubview(view)
    }
    copyButton?.move(to: frame)
  }
}

/// The language above a code block.
private final class CodeLabel: FlippedView {
  private var text = NSAttributedString()

  init() {
    super.init(frame: .zero)
    #if canImport(UIKit)
      isOpaque = false
      contentMode = .redraw
      isAccessibilityElement = true
      accessibilityTraits = .staticText
      registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: CodeLabel, _) in
        view.setNeedsDisplay()
      }
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func show(_ block: CodeBlock) {
    let name = block.language?.uppercased() ?? "CODE"
    guard name != text.string || text.length == 0 else { return }
    text = NSAttributedString(string: name, attributes: block.sheet.labelAttributes)
    #if canImport(UIKit)
      accessibilityLabel = name
      setNeedsDisplay()
    #else
      needsDisplay = true
    #endif
  }

  override func draw(_ rect: CGRect) {
    let height = text.size().height
    text.draw(
      with: CGRect(x: 0, y: (bounds.height - height) / 2, width: bounds.width, height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil)
  }
}
