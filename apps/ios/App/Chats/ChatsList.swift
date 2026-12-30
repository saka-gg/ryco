import RycoDesign
import RycoRuntime
import SwiftUI

/// One filter's list, under the header and the chips.
struct ChatsList: View {
  /// The room below the last row, above the tab bar: it scrolls clear of the button over the list.
  private static let bottomInset: CGFloat = 90
  /// How far the list is pulled down before letting go asks for the machines.
  private static let pullDistance: CGFloat = 70

  private struct Place: Equatable {
    var offset: CGFloat
    var end: CGFloat

    init(_ geometry: ScrollGeometry) {
      let insets = geometry.contentInsets
      offset = geometry.contentOffset.y + insets.top
      end = geometry.contentSize.height + insets.top + insets.bottom - geometry.containerSize.height
    }
  }

  let chats: TopicStore<ChatsListTopic>
  let state: ChatsListTopic.State
  let memory: ChatsScrollMemory
  let reveal: ChipsReveal
  /// The chips lie over the list and leave with it.
  let chipsHeight: CGFloat

  @Environment(RycoCore.self) private var core
  @Environment(Stage.self) private var stage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var position: ScrollPosition
  @State private var slides = RowSlides()
  @State private var shown = ShownRows()

  init(
    chats: TopicStore<ChatsListTopic>, state: ChatsListTopic.State, memory: ChatsScrollMemory,
    reveal: ChipsReveal, chipsHeight: CGFloat
  ) {
    self.chats = chats
    self.state = state
    self.memory = memory
    self.reveal = reveal
    self.chipsHeight = chipsHeight
    let offset = memory.offset(of: state.filter, listKey: state.listKey)
    _position = State(
      initialValue: offset > 0
        ? ScrollPosition(idType: RowID.self, y: offset) : ScrollPosition(idType: RowID.self))
  }

  var body: some View {
    let rows = chats.lists.rows.rows
    let ids = rows.map(\.id)
    ScrollView {
      LazyVStack(spacing: 0) {
        top
        if let empty = state.emptyState {
          EmptyChats(state: empty)
        } else if rows.isEmpty, state.loading {
          ProgressView().tint(.ryco.spinner).padding(.vertical, 48)
        }
        ChatsRows(
          rows: rows, actionSets: state.actionSets, words: state.words,
          isBelowLine: state.line != nil, shown: shown)
      }
      // Rows that come in above do not move what is being read.
      .scrollTargetLayout()
      // A chat that changes its section goes there, so that the eye can follow it.
      .animation(
        slides.motion(to: ids, isLoading: state.loading)?.animation(reduceMotion: reduceMotion),
        value: ids)
    }
    .revealsRows(of: shown, position: $position)
    .contentMargins(.top, chipsHeight, for: .scrollContent)
    .contentMargins(
      .bottom, dynamicTypeSize.isAccessibilitySize ? .ryco.x6 : Self.bottomInset, for: .scrollContent)
    .scrollPosition($position)
    .onScrollGeometryChange(for: Place.self, of: Place.init) { _, place in
      memory.record(place.offset, of: state.filter, listKey: state.listKey)
      reveal.scrolled(to: place.offset, end: place.end)
    }
    .onScrollPhaseChange { old, new, context in
      guard old == .interacting, new != .interacting else { return }
      if Place(context.geometry).offset < -Self.pullDistance {
        core.send(ChatsCheckMachinesCommand())
      }
    }
    .onChange(of: stage.scrollsToTop) {
      withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
        position.scrollTo(edge: .top)
      }
    }
    .accessibilityIdentifier("chats.list")
    .onChange(of: rows.isEmpty, initial: true) { if !rows.isEmpty { LaunchMark.chats.reached() } }
  }

  /// What stands over the rows, whatever they are.
  @ViewBuilder private var top: some View {
    if let line = state.line { ChatsSlimLine(line: line).transition(.identity) }
    if let waiting = state.needsVerification { NeedsVerificationCard(waiting: waiting) }
    WaitingTasks()
    // Without a heading the card keeps a little off the chips.
    if state.filter == .needsYou { Color.clear.frame(height: 4) }
  }
}

/// The rows that are on the screen, to bring one back that is not. Nothing is drawn from it, and
/// it stays the same object, so that a row does not change with every reading of the list.
@MainActor final class ShownRows {
  fileprivate var rows: Set<RowID> = []
  fileprivate var scroll: ((RowID) -> Void)?

  func reveal(_ row: RowID) {
    if !rows.contains(row) { scroll?(row) }
  }
}

extension View {
  /// On the scroll view around ``ChatsRows``.
  func revealsRows(of shown: ShownRows, position: Binding<ScrollPosition>) -> some View {
    modifier(RevealsRows(shown: shown, position: position))
  }
}

private struct RevealsRows: ViewModifier {
  let shown: ShownRows
  @Binding var position: ScrollPosition

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    content
      .onScrollTargetVisibilityChange(idType: RowID.self, threshold: 0.9) { shown.rows = Set($0) }
      .onChange(of: reduceMotion, initial: true) {
        shown.scroll = { row in
          withAnimation(RycoMotion.levelIn.animation(reduceMotion: reduceMotion)) {
            position.scrollTo(id: row, anchor: .top)
          }
        }
      }
  }
}

/// How rows slide to their new places. They do when a chat changes its section or something folds.
/// When a machine's whole list comes in, rows would run over each other: they just appear.
@MainActor private final class RowSlides {
  private var rows: [RowID] = []
  private var wasLoading = true
  private var motion: RycoMotion?

  /// The same answer for the same rows, however often the view is read.
  func motion(to rows: [RowID], isLoading: Bool) -> RycoMotion? {
    if rows != self.rows {
      // A group closes a little faster than it opens.
      motion = wasLoading || isLoading ? nil : rows.count < self.rows.count ? .levelIn : .resize
      self.rows = rows
    }
    wasLoading = isLoading
    return motion
  }
}

/// The one thing that needs saying over the list: a lost machine, or a limit that was reached.
private struct ChatsSlimLine: View {
  let line: ChatsLine

  @Environment(Router.self) private var router
  @Environment(ChatActions.self) private var actions

  var body: some View {
    RycoSlimLine(
      strong: line.strong, line.text, glyph: line.icon.map(RycoLineGlyph.init),
      actionTitle: line.actionLabel, action: action
    )
    .accessibilityIdentifier("chats.line")
  }

  private var action: (() -> Void)? {
    switch line.action {
    case .none: nil
    case .retry: { actions.retryConnections() }
    case .openUsage: { router.openTab(.usage, parameters: [:]) }
    }
  }
}

/// No chat anywhere yet, and the way to the first one.
private struct EmptyChats: View {
  let state: ChatsEmptyState

  @Environment(Router.self) private var router
  @Environment(ChatActions.self) private var actions

  var body: some View {
    VStack(spacing: .ryco.x2) {
      Text(state.title)
        .rycoFont(size: 21, lineHeight: 28, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
      Text(state.detail)
        .rycoFont(size: 14, lineHeight: 20)
        .foregroundStyle(.ryco.foregroundSecondary)
      Button(action: act) {
        Text(state.actionLabel)
          .rycoFont(size: 16, lineHeight: 20, .medium)
          .foregroundStyle(.ryco.foreground)
          .padding(.horizontal, .ryco.x5)
          .padding(.vertical, .ryco.x3)
          .frame(minWidth: 230, minHeight: 48)
          .background(.ryco.subtleStrong, in: RoundedRectangle(cornerRadius: 24, style: .circular))
          .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .padding(.top, .ryco.x3)
      .accessibilityIdentifier("chats.empty.action")
    }
    .multilineTextAlignment(.center)
    .padding(.horizontal, 48)
    .frame(maxWidth: .infinity, minHeight: 560)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("chats.empty")
  }

  private func act() {
    switch state.action {
    case .connectNode: router.open(ConnectionsRoute())
    case .addProject: router.open(AddProjectRoute())
    case .newChat: router.open(NewTaskRoute(chat: "1"))
    case .retry: actions.retryConnections()
    }
  }
}
