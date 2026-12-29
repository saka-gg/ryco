import Observation
import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

/// A match of a search: its row, and which of the matches in it.
struct FoundMatch: Equatable {
  var row: String
  var occurrence: Int
  /// Its text shows it; else the row is marked.
  var isShown = true
}

/// What is open, highlighted and followed in one chat's feed, and the way to scroll it from
/// elsewhere on the screen. It outlives the rows, which come and go as they scroll.
@MainActor @Observable final class ThreadFeedModel {
  fileprivate(set) var isFollowing = true
  /// The row a link led to, marked for a moment.
  private(set) var highlightedRow: String?
  /// The match the reader is at, marked while they search.
  var found: FoundMatch?
  /// What a search marks in the texts, as a regular expression.
  var findPattern: String?
  /// Rows and steps the reader opened, by id.
  private var opened: Set<String> = []
  /// The list moved.
  @ObservationIgnored var onScroll: ((FeedScroll) -> Void)?
  @ObservationIgnored fileprivate weak var list: FeedListView?
  @ObservationIgnored private var pendingRow: String?
  /// On the way to the match, until the reader scrolls themselves: its text may still be laid out.
  @ObservationIgnored fileprivate var isSeeking = false
  /// Where a text last said the match is.
  @ObservationIgnored private var place: (match: FoundMatch, rect: CGRect, view: WeakView)?

  func isOpen(_ id: String) -> Bool { opened.contains(id) }
  func toggle(_ id: String) { if opened.remove(id) == nil { opened.insert(id) } }

  /// Goes to the end and follows it again. The composer calls it when the reader sends.
  func jumpToLatest() {
    isSeeking = false
    list?.jumpToLatest()
  }

  func showFound(_ match: FoundMatch) {
    found = match
    isSeeking = true
    // In a row on screen the text says where its match is; going to its start first would jump.
    guard list?.isShowing(RowID(match.row)) != true else {
      if let place, place.match == match, let view = place.view.view {
        list?.scroll(to: place.rect, in: view)
      }
      return
    }
    pendingRow = match.row
    showPendingRow()
  }

  /// Which match of this row the reader is at.
  func occurrence(in row: String) -> Int? { found?.row == row ? found?.occurrence : nil }

  /// A text says where the match the reader is at is.
  func showMatch(_ rect: CGRect, in view: UIView) {
    if let found { place = (found, rect, WeakView(view: view)) }
    if isSeeking { list?.scroll(to: rect, in: view) }
  }

  func show(row: String) {
    pendingRow = row
    showPendingRow()
    highlightedRow = row
    Task {
      try? await Task.sleep(for: .seconds(2.5))
      if highlightedRow == row { highlightedRow = nil }
    }
  }

  /// The answer that names a row can come before the row itself.
  fileprivate func showPendingRow() {
    guard let row = pendingRow, let list, list.window != nil, list.has(RowID(row)) else { return }
    pendingRow = nil
    list.scroll(to: RowID(row))
  }
}

private struct WeakView { weak var view: UIView? }

/// One chat's conversation as a list that follows its end. `insets` are what lies over it at the
/// top and the bottom of the screen.
struct ThreadFeed: UIViewRepresentable {
  /// The button for older messages, before the rows.
  static let olderRow = RowID("feed.older")

  let store: TopicStore<ThreadTimelineTopic>
  let state: ThreadTimelineTopic.State
  let model: ThreadFeedModel
  let actions: ThreadActions
  let insets: EdgeInsets

  @Environment(\.rycoTypography) private var typography
  @Environment(\.markdownWrapsCode) private var wrapsCode
  @Environment(ReplyReader.self) private var reader
  @Environment(Router.self) private var router
  @Environment(RycoCore.self) private var core

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> FeedListView {
    let list = FeedListView()
    let model = model
    model.list = list
    // A new list follows, whatever the last one did.
    Task { @MainActor in if !model.isFollowing { model.isFollowing = list.follow.isFollowing } }
    list.onFollowChange = { isFollowing in
      // Not inside the layout pass or the update the change came from.
      Task { @MainActor in model.isFollowing = isFollowing }
    }
    list.onReaderScroll = { model.isSeeking = false }
    list.onScroll = { scroll in
      Task { @MainActor in model.onScroll?(scroll) }
    }
    return list
  }

  func updateUIView(_ list: FeedListView, context: Context) {
    let rows = store.lists.rows.rows
    let coordinator = context.coordinator
    let (actions, model, router, core, store) = (actions, model, router, core, store)
    let (typography, wrapsCode, reader) = (typography, wrapsCode, reader)
    actions.images = {
      store.lists.rows.rows.flatMap { row in
        guard let message = row.value.message, !message.sending else { return [ThreadOpened]() }
        return message.attachments.filter { $0.kind == .image }
          .compactMap { ThreadOpened($0, of: message.messageId) }
      }
    }
    list.onReachStart = { readerDragged in
      guard let older = store.state?.older, older.available, !older.loading else {
        return false
      }
      actions.loadOlder(.startReached, readerDragged: readerDragged)
      return true
    }
    let before = coordinator.rows
    coordinator.rows = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
    // A row that went and came back since the last time is another object under the same id.
    let replaced = rows.filter { row in before[row.id].map { $0 !== row } ?? false }.map(\.id)
    list.content = { [weak coordinator] id in
      AnyView(
        Group {
          if id == Self.olderRow {
            OlderMessagesButton(store: store)
          } else if let row = coordinator?.rows[id] {
            ThreadRowView(row: row, steps: store.lists.steps)
          }
        }
        .environment(actions)
        .environment(model)
        .environment(router)
        .environment(core)
        .environment(reader)
        .markdownWrapsCode(wrapsCode)
        .rycoRoot(typography: typography))
    }
    if coordinator.typography != typography || coordinator.wrapsCode != wrapsCode {
      coordinator.typography = typography
      coordinator.wrapsCode = wrapsCode
      if !list.indexPathsForVisibleItems.isEmpty { list.reloadData() }
    }
    if state.older.failed, !coordinator.olderFailed { list.askAgain() }
    coordinator.olderFailed = state.older.failed
    context.animate { list.setInsets(top: insets.top, bottom: insets.bottom) }

    let leading = state.older.available ? [Self.olderRow] : []
    list.show(leading + rows.map(\.id), leadingRows: leading.count) { index in
      index < leading.count ? 44 : Self.estimatedHeight(of: rows[index - leading.count].value)
    }
    list.redraw(replaced)
    model.showPendingRow()

    // A message of the reader's own, still on its way: they are at the composer, not reading back.
    if let sent = state.live.lastSentRowId, sent != coordinator.lastSentRow {
      if coordinator.lastSentRow != nil, store.lists.rows[sent]?.message?.sending == true {
        list.jumpToLatest()
      }
      coordinator.lastSentRow = sent
    }
    coordinator.prepare(rows, width: list.bounds.width, typography: typography)
  }

  static func dismantleUIView(_ list: FeedListView, coordinator: Coordinator) {
    coordinator.preparation?.cancel()
  }

  /// Close enough for the scroll bar; the row's real height replaces it on screen.
  private static func estimatedHeight(of row: ThreadRow) -> CGFloat {
    let lines = CGFloat(row.text.utf8.count / 42 + 1)
    return switch row.kind {
    case .work: 36
    case .marker: 44
    case .user: lines * 24 + 60
    case .assistant, .system: lines * 24 + 24
    case .plan, .exchange: min(lines, 12) * 24 + 120
    }
  }

  @MainActor final class Coordinator {
    var rows: [RowID: KeyedRow<ThreadRow>] = [:]
    var typography: RycoTypography?
    var wrapsCode = false
    var olderFailed = false
    var lastSentRow: String?
    var preparation: Task<Void, Never>?
    private var preparedUpTo: (first: RowID, count: Int, width: CGFloat)?

    /// Lays out the replies the reader will scroll to next, newest first, off the main thread.
    func prepare(_ rows: [KeyedRow<ThreadRow>], width: CGFloat, typography: RycoTypography) {
      guard let first = rows.first?.id, width > 0 else { return }
      if let done = preparedUpTo, done.first == first, done.width == width { return }
      // What a page of older messages added is what comes next; at first it is the end.
      let new =
        preparedUpTo.flatMap { done in
          done.width == width ? rows.firstIndex { $0.id == done.first } : nil
        }.map { rows[..<$0] } ?? rows[...]
      preparedUpTo = (first, rows.count, width)
      let texts = new.suffix(60).reversed()
        .filter { $0.value.kind == .assistant && !$0.value.streaming }
        .prefix(30).map(\.value.text)
      preparation?.cancel()
      preparation = Task { [wrapsCode] in
        await ThreadText.prepare(
          texts, width: width, typography: typography, wrapsCode: wrapsCode)
      }
    }
  }
}

private struct OlderMessagesButton: View {
  let store: TopicStore<ThreadTimelineTopic>
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    let older = store.state?.older
    Button(older?.label ?? "") { actions.loadOlder(.tap, readerDragged: true) }
      .rycoFont(.label)
      .foregroundStyle(.ryco.foregroundMuted)
      .buttonStyle(.rycoPress)
      .padding(.horizontal, .ryco.x4)
      .frame(maxWidth: .infinity, minHeight: 44)
      .disabled(older?.loading ?? true)
      .accessibilityIdentifier("thread.older")
  }
}
