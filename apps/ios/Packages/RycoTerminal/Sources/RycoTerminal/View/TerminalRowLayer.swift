#if canImport(UIKit)
  import UIKit

  /// One line, drawn again only when something on it changed. Scrolling just moves it.
  final class TerminalRowLayer: CALayer {
    struct Content: Equatable {
      var line: TerminalLine
      var palette: TerminalPalette
      var cursor: TerminalCursorMark?
    }

    private var content: Content?
    private var painter: TerminalPainter?

    func show(_ content: Content, with painter: TerminalPainter) {
      if self.content == content, self.painter === painter { return }
      self.content = content
      self.painter = painter
      setNeedsDisplay()
    }

    override func draw(in context: CGContext) {
      guard let content, let painter else { return }
      painter.draw(
        content.line, content.palette, cursor: content.cursor, in: context, width: bounds.width)
    }

    /// Lines are where they are; nothing slides there.
    override func action(forKey event: String) -> (any CAAction)? { nil }
  }
#endif
