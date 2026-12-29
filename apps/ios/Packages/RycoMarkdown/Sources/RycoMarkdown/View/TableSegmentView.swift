import RycoDesign
import SwiftUI

/// A table that scrolls sideways. It draws all its cells itself: a text view for each would cost a
/// large table many times what the rest of a reply does.
final class TableSegmentView: FlippedView, SegmentView {
  private var table: TableBlock
  private let open: @MainActor (MarkdownLink) -> Void
  private let card = CardView(fill: nil, border: .mdHr, radius: 8)
  private let scroll: SidewaysScrollView
  /// By their first row.
  private var bands: [Int: TableBandView] = [:]
  #if canImport(UIKit)
    private var selection: CellSelection?
  #endif

  /// About how tall one drawn piece is.
  private static let bandHeight: CGFloat = 400

  init(_ table: TableBlock, open: @escaping @MainActor (MarkdownLink) -> Void) {
    self.table = table
    self.open = open
    scroll = SidewaysScrollView(card)
    super.init(frame: .zero)
    addSubview(scroll)
    #if canImport(UIKit)
      card.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
      card.addGestureRecognizer(
        UILongPressGestureRecognizer(target: self, action: #selector(pressed)))
      card.addInteraction(UIEditMenuInteraction(delegate: self))
    #else
      card.addGestureRecognizer(NSClickGestureRecognizer(target: self, action: #selector(tapped)))
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func update(_ segment: Segment, frame: CGRect, visible: CGRect) {
    guard case .table(let table) = segment.content else { return }
    let isNew = table !== self.table
    self.table = table
    move(to: frame)
    scroll.layOut(CGRect(origin: .zero, size: frame.size), contentSize: table.size)
    #if canImport(UIKit)
      if isNew {
        endSelection()
        accessibilityCells = nil
      }
    #endif

    let shown = visible.offsetBy(dx: 0, dy: -frame.minY)
    var row = 0
    var starts: Set<Int> = []
    while row < table.rows.count {
      let first = row
      let top = first == 0 ? 0 : table.offsets[first] - TableBlock.line
      while row < table.rows.count, table.offsets[row + 1] - top < Self.bandHeight || row == first {
        row += 1
      }
      let bottom =
        row == table.rows.count ? table.size.height : table.offsets[row] - TableBlock.line
      guard top <= shown.maxY, bottom >= shown.minY else { continue }
      starts.insert(first)
      let area = CGRect(x: 0, y: top, width: table.size.width, height: bottom - top)
      if let band = bands[first] {
        if isNew || band.frame != area { band.show(table, area) }
      } else {
        let band = TableBandView()
        bands[first] = band
        card.addSubview(band)
        band.show(table, area)
      }
    }
    for (first, band) in bands where !starts.contains(first) {
      band.removeFromSuperview()
      bands[first] = nil
    }
  }

  func reveal(_ rect: CGRect) { scroll.reveal(rect) }

  #if canImport(UIKit)
    @objc private func tapped(_ gesture: UIGestureRecognizer) {
      endSelection()
      if let link = table.link(at: gesture.location(in: card)) { open(link) }
    }

    // MARK: Selecting a cell's text

    /// The text view that stands in for a drawn cell while its text is selected.
    private struct CellSelection {
      let row: Int
      let column: Int
      let view: MarkdownTextView
    }

    @objc private func pressed(_ gesture: UIGestureRecognizer) {
      guard gesture.state == .began else { return }
      let point = gesture.location(in: card)
      guard let cell = table.cell(at: point) else { return }
      select(row: cell.row, column: cell.column)
      card.interactions.lazy.compactMap { $0 as? UIEditMenuInteraction }.first?
        .presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
    }

    func select(row: Int, column: Int) {
      endSelection()
      let cell = table.rows[row].cells[column]
      let copy = TextBlock(cell.storage, width: cell.container.size.width)
      let view = MarkdownTextView(copy, open: open)
      view.frame.origin = table.cellOrigin(row: row, column: column)
      view.frame.size = CGSize(width: cell.container.size.width, height: copy.size.height)
      card.addSubview(view)
      selection = CellSelection(row: row, column: column, view: view)
      hideCell(row, column)
      view.becomeFirstResponder()
      view.selectedRange = NSRange(location: 0, length: view.textStorage.length)
    }

    private func endSelection() {
      guard let selection else { return }
      selection.view.resignFirstResponder()
      selection.view.release()
      self.selection = nil
      hideCell(nil, nil)
    }

    /// The text view shows the cell's text, so the drawing below must not.
    private func hideCell(_ row: Int?, _ column: Int?) {
      for band in bands.values {
        band.hiddenCell = if let row, let column { (row, column) } else { nil }
        band.setNeedsDisplay()
      }
    }

    // MARK: Accessibility

    private var accessibilityCells: [UIAccessibilityElement]?

    override var accessibilityElements: [Any]? {
      get {
        if let accessibilityCells { return accessibilityCells }
        let cells = table.rows.indices.flatMap { row in
          table.rows[row].cells.indices.map { column in
            let cell = CellElement(accessibilityContainer: card)
            cell.accessibilityLabel = table.text(row: row, column: column)
            cell.accessibilityTraits = row == 0 ? .header : .staticText
            cell.accessibilityFrameInContainerSpace = CGRect(
              x: table.columns[column], y: table.offsets[row],
              width: table.columns[column + 1] - table.columns[column],
              height: table.rows[row].height)
            if let link = table.firstLink(row: row, column: column) {
              cell.accessibilityTraits = .link
              cell.activate = { [weak self] in self?.open(link) }
            }
            return cell
          }
        }
        accessibilityCells = cells
        return cells
      }
      set {}
    }

    private final class CellElement: UIAccessibilityElement {
      var activate: (() -> Void)?
      override func accessibilityActivate() -> Bool {
        activate?()
        return activate != nil
      }
    }
  #else
    @objc private func tapped(_ gesture: NSGestureRecognizer) {
      if let link = table.link(at: gesture.location(in: card)) { open(link) }
    }
  #endif
}

#if canImport(UIKit)
  extension TableSegmentView: @preconcurrency UIEditMenuInteractionDelegate {
    func editMenuInteraction(
      _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
      suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      guard let selection else { return nil }
      let cell = table.text(row: selection.row, column: selection.column)
      let table = table.plainText
      return UIMenu(children: [
        UIAction(title: "Copy") { _ in UIPasteboard.general.string = cell },
        UIAction(title: "Copy Table") { _ in UIPasteboard.general.string = table },
      ])
    }
  }
#endif

/// Some rows of a table.
private final class TableBandView: FlippedView {
  private var table: TableBlock?
  var hiddenCell: (row: Int, column: Int)?

  init() {
    super.init(frame: .zero)
    #if canImport(UIKit)
      isOpaque = false
      contentMode = .redraw
      registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: TableBandView, _) in
        view.setNeedsDisplay()
      }
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func show(_ table: TableBlock, _ frame: CGRect) {
    self.table = table
    move(to: frame)
    #if canImport(UIKit)
      setNeedsDisplay()
    #else
      needsDisplay = true
    #endif
  }

  override func draw(_ rect: CGRect) {
    #if canImport(UIKit)
      guard let context = UIGraphicsGetCurrentContext() else { return }
    #else
      guard let context = NSGraphicsContext.current?.cgContext else { return }
    #endif
    context.translateBy(x: 0, y: -frame.minY)
    table?.draw(in: rect.offsetBy(dx: 0, dy: frame.minY), except: hiddenCell)
  }
}
