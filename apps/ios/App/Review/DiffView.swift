import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

enum DiffDirection { case previous, next }

/// Whether there is a file on either side.
struct DiffNeighbours: Equatable {
  var previous = false
  var next = false
}

/// A diff's lines. UIKit's table, because SwiftUI's lists lay out every row before one that is
/// scrolled to, and thousands of lines have to move without a hitch, sideways as well.
struct DiffView: View {
  let diff: ReviewDiff
  let wraps: Bool
  let labels: ReviewFileLabels
  let neighbours: DiffNeighbours
  /// The reader pulled the lines past their edge.
  let turn: (DiffDirection) -> Void
  let expand: (_ gap: String) -> Void

  @Environment(\.rycoTypography) private var typography
  @State private var rows: DiffRows?
  @State private var colors: [[RycoCodeRun]] = []

  var body: some View {
    ZStack {
      if let rows {
        DiffTable(
          rows: rows, colors: colors, wraps: wraps, surface: typography.codeSurface,
          labels: labels, neighbours: neighbours, turn: turn, expand: expand)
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
  let neighbours: DiffNeighbours
  let turn: (DiffDirection) -> Void
  let expand: (_ gap: String) -> Void

  func makeUIView(context: Context) -> DiffTableView { DiffTableView() }

  func updateUIView(_ view: DiffTableView, context: Context) {
    view.expand = expand
    view.turn = turn
    view.neighbours = neighbours
    view.show(rows, colors: colors, wraps: wraps, surface: surface, labels: labels)
  }
}

/// A table inside a scroll view that moves sideways; line numbers and separators stay in place.
private final class DiffTableView: UIView, UITableViewDataSource, UITableViewDelegate {
  var expand: (_ gap: String) -> Void = { _ in }
  var turn: (DiffDirection) -> Void = { _ in }
  var neighbours = DiffNeighbours() {
    didSet { sideways.alwaysBounceHorizontal = neighbours.previous || neighbours.next }
  }

  /// How far past the edge turns to the next file; a finger moves about twice as far.
  private static let turningPull: CGFloat = 56
  private let sideways = UIScrollView()
  private let table = UITableView(frame: .zero, style: .plain)
  private var rows = DiffRows(rows: [], columns: 0, digits: 1)
  private var colors: [[RycoCodeRun]] = []
  private var wraps = false
  private var labels: ReviewFileLabels?
  private var style: DiffStyle?
  private let arrows = (previous: DiffTableView.arrow("chevron.left"), next: DiffTableView.arrow("chevron.right"))
  /// Which edges the lines stood at when the finger came down: a scroll through a long line that
  /// runs into its end turns nothing.
  private var edges = DiffNeighbours()
  private var isTurning = false
  private let tap = UIImpactFeedbackGenerator(style: .light)

  private static func arrow(_ name: String) -> UIImageView {
    let view = UIImageView(
      image: UIImage(
        systemName: name,
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .semibold)))
    view.contentMode = .center
    view.alpha = 0
    return view
  }

  init() {
    super.init(frame: .zero)
    for arrow in [arrows.previous, arrows.next] { addSubview(arrow) }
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
    if style?.surface != surface || style?.digits != rows.digits {
      style = DiffStyle(surface, digits: rows.digits)
    }
    if self.wraps != wraps { sideways.contentOffset.x = 0 }
    self.wraps = wraps
    layoutTable()
    table.reloadData()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard sideways.frame != bounds else { return }
    sideways.frame = bounds
    let arrow = CGSize(width: Self.turningPull, height: bounds.height)
    arrows.previous.frame = CGRect(origin: .zero, size: arrow)
    arrows.next.frame = CGRect(origin: CGPoint(x: bounds.width - arrow.width, y: 0), size: arrow)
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
    showPull()
  }

  /// How far the lines are pulled past an edge that leads somewhere, with that edge.
  private var pull: (direction: DiffDirection, distance: CGFloat)? {
    let end = max(0, sideways.contentSize.width - bounds.width)
    let x = sideways.contentOffset.x
    if x < 0, neighbours.previous, edges.previous { return (.previous, -x) }
    if x > end, neighbours.next, edges.next { return (.next, x - end) }
    return nil
  }

  private func showPull() {
    let pull = pull
    for (arrow, direction) in [(arrows.previous, DiffDirection.previous), (arrows.next, .next)] {
      let distance = pull?.direction == direction ? pull?.distance ?? 0 : 0
      arrow.alpha = min(1, distance / Self.turningPull)
      arrow.tintColor =
        (distance >= Self.turningPull ? RycoColorToken.foreground : .foregroundMuted).platformColor
    }
    let turns = sideways.isDragging && (pull?.distance ?? 0) >= Self.turningPull
    if turns, !isTurning { tap.impactOccurred() }
    isTurning = turns
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    guard scrollView === sideways else { return }
    let end = max(0, sideways.contentSize.width - bounds.width)
    edges = DiffNeighbours(
      previous: sideways.contentOffset.x < 1, next: sideways.contentOffset.x > end - 1)
    tap.prepare()
  }

  func scrollViewWillEndDragging(
    _ scrollView: UIScrollView, withVelocity velocity: CGPoint,
    targetContentOffset: UnsafeMutablePointer<CGPoint>
  ) {
    guard scrollView === sideways, let pull, pull.distance >= Self.turningPull else { return }
    turn(pull.direction)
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
  let digits: Int
  let font: UIFont
  let numberFont: UIFont
  let signFont: UIFont
  let text = RycoColorToken.foreground.platformColor
  let muted = RycoColorToken.foregroundMuted.platformColor
  /// Of a changed line's number: on the tint, the color of its side would be too faint to read.
  let strong = RycoColorToken.foregroundSecondary.platformColor
  let screen = RycoColorToken.screen.platformColor
  let separator = RycoColorToken.subtle.platformColor
  let added = RycoColorToken.diffAdd.platformColor
  let deleted = RycoColorToken.diffDel.platformColor
  /// Wide enough for the highest line number in it.
  let gutterWidth: CGFloat
  static let signWidth: CGFloat = 12
  /// Of the code, after the line number and the sign.
  let codeInset: CGFloat
  private let column: CGFloat
  private var colors: [UInt64: UIColor] = [:]

  init(_ surface: RycoCodeSurface, digits: Int) {
    self.surface = surface
    self.digits = digits
    font = .monospacedSystemFont(ofSize: surface.fontSize, weight: .regular)
    numberFont = .monospacedDigitSystemFont(ofSize: surface.lineNumberFontSize, weight: .regular)
    signFont = .monospacedSystemFont(ofSize: surface.lineNumberFontSize, weight: .bold)
    column = ("0" as NSString).size(withAttributes: [.font: font]).width
    let digit = ("0" as NSString).size(withAttributes: [.font: numberFont]).width
    gutterWidth = max(
      surface.gutterWidth, (digit * CGFloat(digits) + Self.signWidth + 9).rounded(.up))
    codeInset = gutterWidth + surface.codePadding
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
  private var metrics: (rowHeight: CGFloat, gutter: CGFloat, padding: CGFloat)?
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
    metrics = (style.surface.rowHeight, style.gutterWidth, style.surface.codePadding)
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
      number.textColor = tone == nil ? style.muted : style.strong
      number.text = row.number.map(String.init)
      sign.font = style.signFont
      sign.textColor = style.text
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
    guard let metrics else { return }
    let height = contentView.bounds.height
    if isSeparator {
      expandIcon.frame = CGRect(x: pinned.minX, y: 0, width: metrics.gutter, height: height)
      caption.frame = CGRect(
        x: pinned.minX + metrics.gutter + metrics.padding, y: 0,
        width: max(0, pinned.width - metrics.gutter - metrics.padding * 2),
        height: height)
      return
    }
    gutter.frame = CGRect(x: pinned.minX, y: 0, width: metrics.gutter, height: height)
    gutterTint.frame = gutter.bounds
    let signWidth = DiffStyle.signWidth
    number.frame = CGRect(
      x: 0, y: 0, width: metrics.gutter - signWidth - 3, height: metrics.rowHeight)
    sign.frame = CGRect(
      x: metrics.gutter - signWidth, y: 0, width: signWidth, height: metrics.rowHeight)
    let x = metrics.gutter + metrics.padding
    code.frame = CGRect(
      x: x, y: 0, width: max(0, contentView.bounds.width - x - metrics.padding),
      height: height)
  }
}
