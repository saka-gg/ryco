import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

/// A diff's lines. UIKit's table, because SwiftUI's lists lay out every row before one that is
/// scrolled to, and thousands of lines have to move without a hitch, sideways as well.
struct DiffView: View {
  let diff: ReviewDiff
  let wraps: Bool
  let labels: ReviewFileLabels
  let expand: (_ gap: String) -> Void

  @Environment(\.rycoTypography) private var typography
  @State private var rows: DiffRows?
  @State private var colors: [[RycoCodeRun]] = []

  var body: some View {
    ZStack {
      if let rows {
        DiffTable(
          rows: rows, colors: colors, wraps: wraps, surface: typography.codeSurface,
          labels: labels, expand: expand)
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .task(id: diff.revision) {
      let read = await DiffRows.read(diff)
      guard !Task.isCancelled else { return }
      (rows, colors) = (read, [])
      guard let runs = await read.colors(in: diff.language), !Task.isCancelled else { return }
      colors = runs
    }
  }
}

private struct DiffTable: UIViewRepresentable {
  let rows: DiffRows
  let colors: [[RycoCodeRun]]
  let wraps: Bool
  let surface: RycoCodeSurface
  let labels: ReviewFileLabels
  let expand: (_ gap: String) -> Void

  func makeUIView(context: Context) -> DiffTableView { DiffTableView() }

  func updateUIView(_ view: DiffTableView, context: Context) {
    view.expand = expand
    view.show(rows, colors: colors, wraps: wraps, surface: surface, labels: labels)
  }
}

/// A table inside a scroll view that moves sideways; line numbers and separators stay in place.
private final class DiffTableView: UIView, UITableViewDataSource, UITableViewDelegate {
  var expand: (_ gap: String) -> Void = { _ in }

  private let sideways = UIScrollView()
  private let table = UITableView(frame: .zero, style: .plain)
  private var rows = DiffRows(rows: [], columns: 0)
  private var colors: [[RycoCodeRun]] = []
  private var wraps = false
  private var labels: ReviewFileLabels?
  private var style: DiffStyle?

  init() {
    super.init(frame: .zero)
    sideways.delegate = self
    sideways.isDirectionalLockEnabled = true
    sideways.alwaysBounceHorizontal = false
    sideways.contentInsetAdjustmentBehavior = .never
    addSubview(sideways)
    table.dataSource = self
    table.delegate = self
    table.separatorStyle = .none
    table.backgroundColor = .clear
    table.contentInsetAdjustmentBehavior = .never
    table.showsHorizontalScrollIndicator = false
    table.register(DiffCell.self, forCellReuseIdentifier: "line")
    table.accessibilityIdentifier = "diff.lines"
    sideways.addSubview(table)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(
    _ rows: DiffRows, colors: [[RycoCodeRun]], wraps: Bool, surface: RycoCodeSurface,
    labels: ReviewFileLabels
  ) {
    // The screen around it is drawn again for less.
    guard
      rows.id != self.rows.id || colors.count != self.colors.count || wraps != self.wraps
        || surface != style?.surface || labels != self.labels
    else { return }
    self.rows = rows
    self.colors = colors
    self.labels = labels
    if style?.surface != surface { style = DiffStyle(surface) }
    if self.wraps != wraps { sideways.contentOffset.x = 0 }
    self.wraps = wraps
    layoutTable()
    table.reloadData()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard sideways.frame != bounds else { return }
    sideways.frame = bounds
    layoutTable()
    if wraps { table.reloadData() }
  }

  private func layoutTable() {
    guard let style else { return }
    let width = wraps ? bounds.width : max(bounds.width, style.width(columns: rows.columns))
    table.frame = CGRect(x: 0, y: 0, width: width, height: bounds.height)
    sideways.contentSize = table.frame.size
    table.rowHeight = style.surface.rowHeight
    table.estimatedRowHeight = wraps ? style.surface.rowHeight : 0
    pinIndicator()
  }

  /// The table's own edge is out of sight when it is wider than the screen.
  private func pinIndicator() {
    table.verticalScrollIndicatorInsets.right = max(
      0, table.frame.width - bounds.width - max(0, sideways.contentOffset.x))
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard scrollView === sideways else { return }
    pinIndicator()
    for case let cell as DiffCell in table.visibleCells { pin(cell) }
  }

  private func pin(_ cell: DiffCell) {
    cell.pinned = CGRect(x: max(0, sideways.contentOffset.x), y: 0, width: bounds.width, height: 0)
  }

  // MARK: Rows

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    rows.rows.count
  }

  func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
    guard let style else { return 0 }
    let row = rows.rows[indexPath.row]
    if row.kind == .separator { return .ryco.touchTarget }
    return wraps ? style.height(of: row, width: bounds.width) : style.surface.rowHeight
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "line", for: indexPath) as! DiffCell
    guard let style, let labels else { return cell }
    let index = indexPath.row
    cell.show(
      rows.rows[index], colors: colors.indices.contains(index) ? colors[index] : [], wraps: wraps,
      style: style, expandHint: labels.expandHint)
    cell.accessibilityCustomActions =
      rows.rows[index].kind == .separator
      ? nil
      : [
        UIAccessibilityCustomAction(name: labels.copyLine) { [weak self] _ in
          self?.copyLine(index) ?? false
        },
        UIAccessibilityCustomAction(name: labels.copyBlock) { [weak self] _ in
          self?.copyBlock(index) ?? false
        },
      ]
    pin(cell)
    return cell
  }

  func tableView(
    _ tableView: UITableView, willSelectRowAt indexPath: IndexPath
  ) -> IndexPath? {
    if let gap = rows.rows[indexPath.row].section?.gap { expand(gap) }
    return nil
  }

  func tableView(_ tableView: UITableView, shouldHighlightRowAt indexPath: IndexPath) -> Bool {
    rows.rows[indexPath.row].section?.gap != nil
  }

  func tableView(
    _ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath, point: CGPoint
  ) -> UIContextMenuConfiguration? {
    let index = indexPath.row
    guard let labels, rows.rows[index].kind != .separator else { return nil }
    return UIContextMenuConfiguration(
      identifier: index as NSNumber, previewProvider: nil,
      actionProvider: { [weak self] _ in
      UIMenu(children: [
        UIAction(title: labels.copyLine, image: UIImage(systemName: "doc.on.doc")) { _ in
          self?.copyLine(index)
        },
        UIAction(title: labels.copyBlock, image: UIImage(systemName: "text.justify.left")) { _ in
          self?.copyBlock(index)
        },
      ])
    })
  }

  /// A row is as wide as the longest line, so the preview is what is seen of it.
  func tableView(
    _ tableView: UITableView,
    previewForHighlightingContextMenuWithConfiguration configuration: UIContextMenuConfiguration
  ) -> UITargetedPreview? {
    guard let index = configuration.identifier as? NSNumber,
      let cell = tableView.cellForRow(at: IndexPath(row: index.intValue, section: 0)) as? DiffCell
    else { return nil }
    let parameters = UIPreviewParameters()
    parameters.visiblePath = UIBezierPath(
      rect: CGRect(
        x: cell.pinned.minX, y: 0, width: cell.pinned.width, height: cell.bounds.height))
    return UITargetedPreview(view: cell, parameters: parameters)
  }

  @discardableResult private func copyLine(_ index: Int) -> Bool {
    guard rows.rows.indices.contains(index) else { return false }
    let row = rows.rows[index]
    UIPasteboard.general.string = row.whole ?? row.text
    return true
  }

  @discardableResult private func copyBlock(_ index: Int) -> Bool {
    guard rows.rows.indices.contains(index) else { return false }
    UIPasteboard.general.string = rows.block(around: index)
    return true
  }
}

/// The fonts, colors and sizes of the rows, made once for a text size.
private final class DiffStyle {
  let surface: RycoCodeSurface
  let font: UIFont
  let numberFont: UIFont
  let text = RycoColorToken.foreground.platformColor
  let muted = RycoColorToken.foregroundMuted.platformColor
  let screen = RycoColorToken.screen.platformColor
  let separator = RycoColorToken.subtle.platformColor
  let added = RycoColorToken.diffAdd.platformColor
  let deleted = RycoColorToken.diffDel.platformColor
  /// Of the code, after the line number and the sign.
  let codeInset: CGFloat
  private let column: CGFloat
  private var colors: [UInt64: UIColor] = [:]

  init(_ surface: RycoCodeSurface) {
    self.surface = surface
    font = .monospacedSystemFont(ofSize: surface.fontSize, weight: .regular)
    numberFont = .monospacedDigitSystemFont(ofSize: surface.lineNumberFontSize, weight: .regular)
    column = ("0" as NSString).size(withAttributes: [.font: font]).width
    codeInset = surface.gutterWidth + surface.codePadding
  }

  func width(columns: Int) -> CGFloat {
    (codeInset + column * CGFloat(columns) + surface.codePadding * 2).rounded(.up)
  }

  func height(of row: DiffRows.Row, width: CGFloat) -> CGFloat {
    let space = max(column, width - codeInset - surface.codePadding)
    let lines: Int
    if let columns = row.columns {
      let fitting = max(1, Int(space / column))
      lines = max(1, (columns + fitting - 1) / fitting)
    } else {
      let size = attributed(row, colors: [], wraps: true).boundingRect(
        with: CGSize(width: space, height: .greatestFiniteMagnitude),
        options: [.usesLineFragmentOrigin], context: nil)
      lines = max(1, Int((size.height / surface.rowHeight).rounded(.up)))
    }
    return CGFloat(lines) * surface.rowHeight
  }

  func attributed(_ row: DiffRows.Row, colors runs: [RycoCodeRun], wraps: Bool)
    -> NSAttributedString
  {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = wraps ? .byCharWrapping : .byClipping
    paragraph.minimumLineHeight = surface.rowHeight
    paragraph.maximumLineHeight = surface.rowHeight
    let string = NSMutableAttributedString(
      string: row.text,
      attributes: [
        .font: font, .paragraphStyle: paragraph,
        .foregroundColor: row.kind == .remark ? muted : text,
        // Puts the letters in the middle of the taller line.
        .baselineOffset: (surface.rowHeight - font.lineHeight) / 2,
      ])
    var start = row.text.startIndex
    let bytes = row.text.utf8
    var offset = 0
    for run in runs where run.end > offset && run.end <= bytes.count {
      let end = bytes.index(start, offsetBy: run.end - offset)
      string.addAttribute(
        .foregroundColor, value: color(run), range: NSRange(start..<end, in: row.text))
      (start, offset) = (end, run.end)
    }
    return string
  }

  private func color(_ run: RycoCodeRun) -> UIColor {
    let key = UInt64(run.light) << 32 | UInt64(run.dark)
    if let color = colors[key] { return color }
    let (light, dark) = (Self.color(run.light), Self.color(run.dark))
    let color = UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    colors[key] = color
    return color
  }

  private static func color(_ rgba: UInt32) -> UIColor {
    func part(_ shift: UInt32) -> CGFloat { CGFloat(rgba >> shift & 0xff) / 255 }
    return UIColor(red: part(24), green: part(16), blue: part(8), alpha: part(0))
  }
}

private final class DiffCell: UITableViewCell {
  /// The part of the row that is on screen; its height does not count.
  var pinned = CGRect.zero {
    didSet { if pinned != oldValue { setNeedsLayout() } }
  }

  private let code = UILabel()
  /// Opaque, so that code slides away under the number.
  private let gutter = UIView()
  private let gutterTint = UIView()
  private let number = UILabel()
  private let sign = UILabel()
  private let caption = UILabel()
  private let expandIcon = UIImageView(
    image: UIImage(
      systemName: "arrow.up.and.down",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .medium)))
  private var surface: RycoCodeSurface?
  private var isSeparator = false

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    selectionStyle = .none
    number.textAlignment = .right
    caption.lineBreakMode = .byTruncatingTail
    expandIcon.contentMode = .center
    for view in [code, gutter, caption, expandIcon] { contentView.addSubview(view) }
    for view in [gutterTint, number, sign] { gutter.addSubview(view) }
    isAccessibilityElement = true
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(
    _ row: DiffRows.Row, colors: [RycoCodeRun], wraps: Bool, style: DiffStyle, expandHint: String
  ) {
    surface = style.surface
    isSeparator = row.kind == .separator
    let tone: UIColor? =
      switch row.kind {
      case .added: style.added
      case .deleted: style.deleted
      default: nil
      }
    let tint = tone?.withAlphaComponent(0.12)
    backgroundColor = isSeparator ? style.separator : (tint ?? .clear)
    for view in [code, gutter] { view.isHidden = isSeparator }
    for view in [caption, expandIcon] { view.isHidden = !isSeparator }
    accessibilityTraits = .staticText
    accessibilityHint = nil
    accessibilityIdentifier = nil
    if isSeparator {
      caption.font = style.numberFont
      caption.textColor = style.muted
      let words = [row.section?.label, row.section?.heading].compactMap(\.self)
        .filter { !$0.isEmpty }
      caption.text = words.joined(separator: "   ")
      expandIcon.tintColor = style.muted
      expandIcon.isHidden = row.section?.gap == nil
      accessibilityLabel = words.joined(separator: ", ")
      if row.section?.gap != nil {
        accessibilityTraits = .button
        accessibilityHint = expandHint
        accessibilityIdentifier = "diff.expand"
      }
    } else {
      code.numberOfLines = wraps ? 0 : 1
      code.attributedText = style.attributed(row, colors: colors, wraps: wraps)
      gutter.backgroundColor = style.screen
      gutterTint.backgroundColor = tint
      number.font = style.numberFont
      number.textColor = tone ?? style.muted
      number.text = row.number.map(String.init)
      sign.font = style.numberFont
      sign.textColor = tone
      sign.text = row.kind == .added ? "+" : row.kind == .deleted ? "−" : nil
      accessibilityLabel = [sign.text, number.text, row.text].compactMap(\.self)
        .joined(separator: " ")
    }
    setNeedsLayout()
  }

  override func setHighlighted(_ highlighted: Bool, animated: Bool) {
    caption.alpha = highlighted ? 0.5 : 1
    expandIcon.alpha = highlighted ? 0.5 : 1
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let surface else { return }
    let height = contentView.bounds.height
    if isSeparator {
      expandIcon.frame = CGRect(x: pinned.minX, y: 0, width: surface.gutterWidth, height: height)
      caption.frame = CGRect(
        x: pinned.minX + surface.gutterWidth + surface.codePadding, y: 0,
        width: max(0, pinned.width - surface.gutterWidth - surface.codePadding * 2),
        height: height)
      return
    }
    gutter.frame = CGRect(x: pinned.minX, y: 0, width: surface.gutterWidth, height: height)
    gutterTint.frame = gutter.bounds
    let signWidth: CGFloat = 12
    number.frame = CGRect(
      x: 0, y: 0, width: surface.gutterWidth - signWidth - 3, height: surface.rowHeight)
    sign.frame = CGRect(
      x: surface.gutterWidth - signWidth, y: 0, width: signWidth, height: surface.rowHeight)
    let x = surface.gutterWidth + surface.codePadding
    code.frame = CGRect(
      x: x, y: 0, width: max(0, contentView.bounds.width - x - surface.codePadding),
      height: height)
  }
}
