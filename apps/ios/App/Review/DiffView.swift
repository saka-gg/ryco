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
  let diff: DiffContent
  let wraps: Bool
  let labels: DiffLabels
  let neighbours: DiffNeighbours
  /// The reader pulled the lines past their edge.
  let turn: (DiffDirection) -> Void
  let expand: (_ gap: String) -> Void
  /// Where the lines open, marked for the reader.
  var linked: DiffAnchor?
  /// What stands between the lines, and how each of it is drawn.
  var cards: [DiffCard] = []
  var card: (DiffCard.ID) -> AnyView = { _ in AnyView(EmptyView()) }
  /// Counted up to go to the next card.
  var jumps = 0
  /// Counted up to look for something in the lines.
  var finds = 0
  /// Nil where nothing can be said about the lines.
  var commenting: DiffCommenting?

  @Environment(\.rycoTypography) private var typography
  @State private var rows: DiffRows?
  @State private var colors: [[RycoCodeRun]] = []
  @State private var selected: ClosedRange<Int>?

  var body: some View {
    ZStack {
      if let rows {
        DiffTable(
          rows: rows, colors: colors, wraps: wraps, surface: typography.codeSurface,
          labels: labels, neighbours: neighbours, turn: turn, expand: expand, linked: linked,
          cards: cards, card: card, jumps: jumps, finds: finds, selected: commenting == nil ? nil : selected,
          commentHint: commenting?.words.hint, commentLabel: commenting?.words.comment,
          select: { selected = rows.selection(selected, tapping: $0) },
          write: { write($0) })
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .overlay(alignment: .bottom) { selectionBar }
    .sensoryFeedback(.selection, trigger: selected)
    .onChange(of: selected == nil) { _, isNone in
      if !isNone { commenting?.picked() }
    }
    .animation(.snappy(duration: 0.2), value: selected == nil)
    .task(id: diff.revision) {
      let read = await DiffRows.read(diff)
      guard !Task.isCancelled else { return }
      (rows, colors, selected) = (read, [], nil)
      guard let runs = await read.colors(in: diff.language), !Task.isCancelled else { return }
      colors = runs
    }
  }

  @ViewBuilder private var selectionBar: some View {
    if let commenting, let selected, let ends = rows?.anchors(of: selected) {
      DiffSelectionBar(
        title: commenting.words.title(ends.from, ends.to), words: commenting.words,
        write: { write(selected) }, clear: { self.selected = nil }
      )
      .transition(.move(edge: .bottom).combined(with: .opacity))
    }
  }

  private func write(_ lines: ClosedRange<Int>) {
    guard let ends = rows?.anchors(of: lines) else { return }
    selected = nil
    commenting?.write(ends.from, ends.to)
  }
}

private struct DiffTable: UIViewRepresentable {
  let rows: DiffRows
  let colors: [[RycoCodeRun]]
  let wraps: Bool
  let surface: RycoCodeSurface
  let labels: DiffLabels
  let neighbours: DiffNeighbours
  let turn: (DiffDirection) -> Void
  let expand: (_ gap: String) -> Void
  let linked: DiffAnchor?
  let cards: [DiffCard]
  let card: (DiffCard.ID) -> AnyView
  let jumps: Int
  let finds: Int
  let selected: ClosedRange<Int>?
  let commentHint: String?
  let commentLabel: String?
  let select: (Int) -> Void
  let write: (ClosedRange<Int>) -> Void

  func makeUIView(context: Context) -> DiffTableView { DiffTableView() }

  func updateUIView(_ view: DiffTableView, context: Context) {
    view.expand = expand
    view.turn = turn
    view.neighbours = neighbours
    view.linked = linked
    view.card = { [environment = context.environment] in (card($0), environment) }
    view.comments = commentLabel.map { label in
      DiffTableView.Comments(
        label: label, hint: commentHint ?? "", select: select, write: write)
    }
    view.show(
      rows, cards: cards, colors: colors, wraps: wraps, surface: surface, labels: labels)
    view.selected = selected
    view.jumps = jumps
    view.finds = finds
  }
}

/// A table inside a scroll view that moves sideways; line numbers and separators stay in place.
private final class DiffTableView: UIView, UITableViewDataSource, UITableViewDelegate {
  var expand: (_ gap: String) -> Void = { _ in }
  var turn: (DiffDirection) -> Void = { _ in }
  var neighbours = DiffNeighbours() {
    didSet { sideways.alwaysBounceHorizontal = neighbours.previous || neighbours.next }
  }

  struct Comments {
    let label: String
    let hint: String
    let select: (Int) -> Void
    let write: (ClosedRange<Int>) -> Void
  }

  var comments: Comments? {
    didSet {
      guard comments?.label != oldValue?.label || comments?.hint != oldValue?.hint else { return }
      for case let cell as DiffCell in table.visibleCells {
        guard let row = table.indexPath(for: cell)?.row, case .line(let line) = layout[row] else {
          continue
        }
        offerActions(in: cell, line: line)
      }
    }
  }
  var card: (DiffCard.ID) -> (AnyView, EnvironmentValues) = { _ in
    (AnyView(EmptyView()), EnvironmentValues())
  }
  var selected: ClosedRange<Int>? {
    didSet {
      guard selected != oldValue else { return }
      // Room to scroll the last lines out from under the bar.
      table.contentInset.bottom = selected == nil ? 0 : 84
      for case let cell as DiffCell in table.visibleCells {
        guard let row = table.indexPath(for: cell)?.row else { continue }
        cell.isMarked = isMarked(row)
      }
    }
  }
  /// Nil at first: the file before this one had the taps until now.
  var jumps: Int? {
    didSet { if let oldValue, jumps != oldValue { showNextCard() } }
  }
  var finds: Int? {
    didSet { if let oldValue, finds != oldValue { find.presentFindNavigator(showingReplace: false) } }
  }
  private lazy var find = UIFindInteraction(sessionDelegate: self)
  private var search: DiffSearch?
  /// The card a jump went to last.
  private var reached: DiffCard.ID?
  private var cardHeights: [DiffCard.ID: CGFloat] = [:]

  /// Shown in the middle once, when the lines are there.
  var linked: DiffAnchor?
  private var linkedLine: Int?
  private var hasOpened = false

  /// How far past the edge turns to the next file; a finger moves about twice as far.
  private static let turningPull: CGFloat = 56
  private let sideways = UIScrollView()
  private let table = UITableView(frame: .zero, style: .plain)
  private var rows = DiffRows(rows: [], columns: 0, digits: 1)
  private var cards: [DiffCard] = []
  private var layout = DiffLayout(DiffRows(rows: [], columns: 0, digits: 1), cards: [])
  private var colors: [[RycoCodeRun]] = []
  private var wraps = false
  private var labels: DiffLabels?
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
    table.register(DiffCardCell.self, forCellReuseIdentifier: "card")
    table.accessibilityIdentifier = "diff.lines"
    sideways.addSubview(table)
    addInteraction(find)
  }

  /// The find bar belongs to what is first responder.
  override var canBecomeFirstResponder: Bool { true }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(
    _ rows: DiffRows, cards: [DiffCard], colors: [[RycoCodeRun]], wraps: Bool,
    surface: RycoCodeSurface, labels: DiffLabels
  ) {
    // The screen around it is drawn again for less.
    guard
      rows.id != self.rows.id || colors.count != self.colors.count || wraps != self.wraps
        || surface != style?.surface || labels != self.labels
    else {
      show(cards)
      return
    }
    if rows.id != self.rows.id { selected = nil }
    self.rows = rows
    search?.lines = rows
    self.cards = cards
    layout = DiffLayout(rows, cards: cards)
    self.colors = colors
    self.labels = labels
    if style?.surface != surface || style?.digits != rows.digits {
      style = DiffStyle(surface, digits: rows.digits)
    }
    if self.wraps != wraps { sideways.contentOffset.x = 0 }
    self.wraps = wraps
    linkedLine = linked.flatMap(rows.index(of:))
    layoutTable()
    table.reloadData()
    openAtLink()
  }

  private func openAtLink() {
    guard !hasOpened, bounds.height > 0, !rows.rows.isEmpty else { return }
    hasOpened = true
    guard let linkedLine else { return }
    table.layoutIfNeeded()
    table.scrollToRow(
      at: IndexPath(row: layout.row(ofLine: linkedLine), section: 0), at: .middle, animated: false)
  }

  /// The lines are the same: only the cards that came or went move.
  private func show(_ cards: [DiffCard]) {
    if cards != self.cards {
      // The table counts its rows before they change, also when it was just filled.
      table.layoutIfNeeded()
      let old = layout
      self.cards = cards
      layout = DiffLayout(rows, cards: cards)
      let (before, after) = (Set(old.cards.map(\.card)), Set(cards))
      let gone = old.cards.filter { !after.contains($0.card) }
      let new = layout.cards.filter { !before.contains($0.card) }
      let stayed = old.cards.map(\.card).filter(after.contains)
      if stayed == layout.cards.map(\.card).filter(before.contains) {
        table.performBatchUpdates {
          table.deleteRows(at: gone.map { IndexPath(row: $0.row, section: 0) }, with: .fade)
          table.insertRows(at: new.map { IndexPath(row: $0.row, section: 0) }, with: .fade)
        }
      } else {
        table.reloadData()
      }
    }
    // Drawn again with what the screen around them has now, such as another text size.
    for case let cell as DiffCardCell in table.visibleCells {
      guard let row = table.indexPath(for: cell)?.row, case .card(let card) = layout[row] else {
        continue
      }
      let (content, environment) = self.card(card.id)
      cell.show(content, environment: environment)
    }
  }

  /// Goes to the card after the last one, or after the top of the screen, and round again.
  private func showNextCard() {
    let visible = table.indexPathsForVisibleRows?.map(\.row) ?? []
    guard let first = layout.cards.first, let top = visible.first else { return }
    let last = layout.cards.first { $0.card.id == reached && visible.contains($0.row) }?.row
    let next = layout.cards.first { $0.row > last ?? top - 1 } ?? first
    reached = next.card.id
    // The line above it says what it is about.
    let path = IndexPath(row: max(0, next.row - 3), section: 0)
    let isNear = abs(next.row - top) < visible.count * 3
    table.scrollToRow(at: path, at: .top, animated: isNear && !UIAccessibility.isReduceMotionEnabled)
    if !isNear {
      // The way there was estimated; from here it is known.
      table.layoutIfNeeded()
      table.scrollToRow(at: path, at: .top, animated: false)
    }
    UIAccessibility.post(
      notification: .layoutChanged,
      argument: table.cellForRow(at: IndexPath(row: next.row, section: 0)))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard sideways.frame != bounds else { return }
    let shrinks = bounds.height < sideways.frame.height
    sideways.frame = bounds
    let arrow = CGSize(width: Self.turningPull, height: bounds.height)
    arrows.previous.frame = CGRect(origin: .zero, size: arrow)
    arrows.next.frame = CGRect(origin: CGPoint(x: bounds.width - arrow.width, y: 0), size: arrow)
    layoutTable()
    if wraps { table.reloadData() }
    openAtLink()
    // The keyboard comes up while somebody is looking for words.
    if shrinks { showFound() }
  }

  private func layoutTable() {
    guard let style else { return }
    let width = wraps ? bounds.width : max(bounds.width, style.width(columns: rows.columns))
    table.frame = CGRect(x: 0, y: 0, width: width, height: bounds.height)
    sideways.contentSize = table.frame.size
    table.rowHeight = style.surface.rowHeight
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
    for cell in table.visibleCells { pin(cell) }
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

  private func pin(_ cell: UITableViewCell) {
    let pinned = CGRect(
      x: max(0, sideways.contentOffset.x), y: 0, width: bounds.width, height: 0)
    (cell as? DiffCell)?.pinned = pinned
    (cell as? DiffCardCell)?.pinned = pinned
  }

  // MARK: Rows

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    layout.count
  }

  private func height(ofLine line: Int, measuresWraps: Bool) -> CGFloat {
    guard let style else { return 0 }
    let row = rows.rows[line]
    if row.kind == .separator { return .ryco.touchTarget }
    return wraps && measuresWraps
      ? style.height(of: row, width: bounds.width) : style.surface.rowHeight
  }

  func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
    switch layout[indexPath.row] {
    case .line(let line): height(ofLine: line, measuresWraps: true)
    case .card: UITableView.automaticDimension
    }
  }

  /// Exact without wrapping or cards: measuring those has to wait until they are on screen.
  func tableView(_ tableView: UITableView, estimatedHeightForRowAt indexPath: IndexPath) -> CGFloat {
    switch layout[indexPath.row] {
    case .line(let line): height(ofLine: line, measuresWraps: false)
    case .card(let card): cardHeights[card.id] ?? 140
    }
  }

  func tableView(
    _ tableView: UITableView, didEndDisplaying cell: UITableViewCell, forRowAt indexPath: IndexPath
  ) {
    guard cell is DiffCardCell, indexPath.row < layout.count,
      case .card(let card) = layout[indexPath.row]
    else { return }
    cardHeights[card.id] = cell.bounds.height
  }

  private func isMarked(_ row: Int) -> Bool {
    guard case .line(let line) = layout[row] else { return false }
    return line == linkedLine || selected?.contains(line) == true
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    switch layout[indexPath.row] {
    case .card(let card):
      let cell =
        tableView.dequeueReusableCell(withIdentifier: "card", for: indexPath) as! DiffCardCell
      let (content, environment) = self.card(card.id)
      pin(cell)
      cell.show(content, environment: environment)
      return cell
    case .line(let index):
      let cell = tableView.dequeueReusableCell(withIdentifier: "line", for: indexPath) as! DiffCell
      guard let style, let labels else { return cell }
      cell.show(
        rows.rows[index], colors: colors.indices.contains(index) ? colors[index] : [], wraps: wraps,
        style: style, expandHint: labels.expandHint)
      cell.isMarked = isMarked(indexPath.row)
      showMatches(in: cell, line: index)
      offerActions(in: cell, line: index)
      pin(cell)
      return cell
    }
  }

  /// Comments may be known only after the lines are on screen.
  private func offerActions(in cell: DiffCell, line: Int) {
    guard let labels else { return }
    // A separator says itself what a tap does.
    guard rows.rows[line].kind != .separator else {
      cell.accessibilityCustomActions = nil
      return
    }
    cell.accessibilityHint = canComment(on: line) ? comments?.hint : nil
    cell.accessibilityCustomActions = actions(on: line, labels: labels)
  }

  private func canComment(on line: Int) -> Bool {
    comments != nil && rows.rows[line].anchor != nil
  }

  private func actions(on index: Int, labels: DiffLabels) -> [UIAccessibilityCustomAction] {
    var actions = [
      UIAccessibilityCustomAction(name: labels.copyLine) { [weak self] _ in
        self?.copyLine(index) ?? false
      },
      UIAccessibilityCustomAction(name: labels.copyBlock) { [weak self] _ in
        self?.copyBlock(index) ?? false
      },
    ]
    if canComment(on: index), let comments {
      actions.insert(
        UIAccessibilityCustomAction(name: comments.label) { [weak self] _ in
          self?.comment(on: index)
          return true
        }, at: 0)
    }
    return actions
  }

  /// On the picked lines when this is one of them.
  private func comment(on line: Int) {
    let lines = selected.flatMap { $0.contains(line) ? $0 : nil } ?? line...line
    comments?.write(lines)
  }

  func tableView(
    _ tableView: UITableView, willSelectRowAt indexPath: IndexPath
  ) -> IndexPath? {
    guard case .line(let line) = layout[indexPath.row] else { return nil }
    if let gap = rows.rows[line].section?.gap {
      expand(gap)
    } else if canComment(on: line) {
      comments?.select(line)
    }
    return nil
  }

  func tableView(_ tableView: UITableView, shouldHighlightRowAt indexPath: IndexPath) -> Bool {
    guard case .line(let line) = layout[indexPath.row] else { return false }
    return rows.rows[line].section?.gap != nil || canComment(on: line)
  }

  func tableView(
    _ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath, point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard let labels, case .line(let index) = layout[indexPath.row],
      rows.rows[index].kind != .separator
    else { return nil }
    let comment = canComment(on: index) ? comments?.label : nil
    return UIContextMenuConfiguration(
      identifier: indexPath.row as NSNumber, previewProvider: nil,
      actionProvider: { [weak self] _ in
        var actions = [
          UIAction(title: labels.copyLine, image: UIImage(systemName: "doc.on.doc")) { _ in
            self?.copyLine(index)
          },
          UIAction(title: labels.copyBlock, image: UIImage(systemName: "text.justify.left")) { _ in
            self?.copyBlock(index)
          },
        ]
        if let comment {
          actions.insert(
            UIAction(title: comment, image: UIImage(systemName: "text.bubble")) { _ in
              self?.comment(on: index)
            }, at: 0)
        }
        return UIMenu(children: actions)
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

extension DiffTableView: UIFindInteractionDelegate {
  func findInteraction(_ interaction: UIFindInteraction, sessionFor view: UIView) -> UIFindSession? {
    let search = DiffSearch(rows) { [weak self] in self?.showSearch(goesThere: $0) }
    search.firstLine = { [weak self] in
      guard let self, let top = table.indexPathsForVisibleRows?.first?.row else { return 0 }
      return (top..<layout.count).lazy.compactMap {
        if case .line(let line) = self.layout[$0] { line } else { nil }
      }.first ?? rows.rows.count
    }
    self.search = search
    return search
  }

  func findInteraction(_ interaction: UIFindInteraction, didEnd session: UIFindSession) {
    guard session === search else { return }
    search = nil
    showSearch(goesThere: false)
  }

  private func showMatches(in cell: DiffCell, line: Int) {
    guard let search else { return cell.show(matches: [], current: nil) }
    cell.show(matches: search.ranges(in: line), current: search.current(in: line))
  }

  private func showSearch(goesThere: Bool) {
    find.updateResultCount()
    for case let cell as DiffCell in table.visibleCells {
      guard let row = table.indexPath(for: cell)?.row, case .line(let line) = layout[row] else {
        continue
      }
      showMatches(in: cell, line: line)
    }
    if goesThere { showFound() }
  }

  private func showFound() {
    guard let found = search?.found, let style else { return }
    let path = IndexPath(row: layout.row(ofLine: found.line), section: 0)
    let place = style.place(of: found.range, in: rows.rows[found.line], wraps: wraps ? bounds.width : nil)
    table.scrollToRow(at: path, at: .middle, animated: false)
    // The way there was estimated, and a wrapped line can be taller than the screen.
    table.layoutIfNeeded()
    let top = table.rectForRow(at: path).minY + place.minY
    let end = max(0, table.contentSize.height + table.contentInset.bottom - table.bounds.height)
    table.contentOffset.y = min(end, max(0, top - table.bounds.height / 2))
    let shown = sideways.contentOffset.x + style.codeInset...sideways.contentOffset.x + bounds.width
    if !wraps, !(shown.contains(place.minX) && shown.contains(place.maxX)) {
      let end = max(0, sideways.contentSize.width - bounds.width)
      // The start of the lines when the match shows there as well.
      let x = place.maxX < bounds.width ? 0 : place.midX - bounds.width / 2
      sideways.contentOffset.x = min(end, max(0, x))
    }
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
  let marked = RycoColorToken.accent.platformColor.withAlphaComponent(0.24)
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

  /// Where in its row a part of the text stands; `wraps` at that width, or not.
  func place(of range: NSRange, in row: DiffRows.Row, wraps width: CGFloat?) -> CGRect {
    let text = row.text as NSString
    func columns(_ part: NSRange) -> CGFloat {
      row.columns != nil
        ? CGFloat(part.length) * column
        : (text.substring(with: part) as NSString).size(withAttributes: [.font: font]).width
    }
    let x = columns(NSRange(location: 0, length: range.location))
    let size = CGSize(width: columns(range), height: surface.rowHeight)
    guard let width else { return CGRect(origin: CGPoint(x: codeInset + x, y: 0), size: size) }
    let line = (x / max(column, width - codeInset - surface.codePadding)).rounded(.down)
    return CGRect(origin: CGPoint(x: codeInset, y: line * surface.rowHeight), size: size)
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
  /// The code without what a search marks in it.
  private var plain: NSAttributedString?
  private var hasMatches = false
  /// The color of what happened to the line, and the one that marks it.
  private var tints: (tone: UIColor?, marked: UIColor?) = (nil, nil)
  /// Picked by the reader, or what a link leads to.
  var isMarked = false {
    didSet { tint() }
  }

  private func tint() {
    guard !isSeparator else { return }
    let tint = isMarked ? tints.marked : tints.tone
    backgroundColor = tint ?? .clear
    gutterTint.backgroundColor = tint
    accessibilityTraits = isMarked ? [.staticText, .selected] : .staticText
  }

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
    tints = (tone?.withAlphaComponent(0.12), style.marked)
    if isSeparator { backgroundColor = style.separator }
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
      let text = style.attributed(row, colors: colors, wraps: wraps)
      (plain, hasMatches) = (text, false)
      code.attributedText = text
      gutter.backgroundColor = style.screen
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

  /// Marks what a search found in the drawn text, and the one it is at.
  func show(matches: [NSRange], current: NSRange?) {
    guard let plain, !isSeparator, hasMatches || !matches.isEmpty else { return }
    hasMatches = !matches.isEmpty
    let text = NSMutableAttributedString(attributedString: plain)
    for range in matches {
      text.addAttribute(
        .backgroundColor, value: UIColor.systemYellow.withAlphaComponent(0.35), range: range)
    }
    if let current {
      text.addAttributes(
        [.backgroundColor: UIColor.systemYellow, .foregroundColor: UIColor.black], range: current)
    }
    code.attributedText = text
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
