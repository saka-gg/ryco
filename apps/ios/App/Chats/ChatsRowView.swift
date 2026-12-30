import RycoDesign
import RycoRuntime
import SwiftUI

/// The rows of the list, or those a search found, for a lazy stack.
struct ChatsRows: View {
  let rows: [KeyedRow<ChatsRow>]
  let actionSets: [ChatsRowActions]
  let words: ChatsWords
  /// Something stands over the first row.
  var isBelowLine = false
  let shown: ShownRows

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let actionSets = Dictionary(uniqueKeysWithValues: actionSets.map { ($0.id, $0) })
    let first = isBelowLine ? nil : rows.first?.id
    ForEach(rows) { row in
      ChatsRowView(
        row: row.value, actions: row.value.actionsId.flatMap { actionSets[$0] }, words: words,
        isTop: row.id == first, shown: shown
      )
      // Rows come and go at once; what stays slides to its new place.
      .transition(row.value.isInOpenGroup && !reduceMotion ? .groupMember : .identity)
      // The rows after a group slide over its chats, so that these are uncovered in their place.
      .zIndex(row.value.isInOpenGroup ? -1 : 0)
    }
  }
}

extension AnyTransition {
  /// The chats of a group fade while the rows after them slide away, all at once.
  fileprivate static var groupMember: AnyTransition {
    .asymmetric(
      insertion: .opacity.animation(
        .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.2).delay(0.06)),
      removal: .opacity.animation(.timingCurve(0.25, 0.1, 0.25, 1, duration: 0.16)))
  }
}

extension ChatsRow {
  /// One that comes and goes with its group: a chat of it, or its last line.
  fileprivate var isInOpenGroup: Bool {
    switch content {
    case .chat(let chat): chat.member
    case .groupMore: true
    default: false
    }
  }

  fileprivate var actionsId: String? {
    if case .chat(let chat) = content { chat.actionsId } else { nil }
  }
}

/// One line of the list: a heading, a chat, or what folds others.
private struct ChatsRowView: View {
  let row: ChatsRow
  let actions: ChatsRowActions?
  let words: ChatsWords
  let isTop: Bool
  let shown: ShownRows

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    switch row.content {
    case .section(let section): heading(section)
    case .working(let working):
      RycoInboxFold(
        working.title, count: working.count, isExpanded: working.expanded,
        detail: working.longestLabel, detailStart: working.longestStartedAt.flatMap(ThreadDate.parse)
      ) { core.send(ChatsToggleWorkingCommand()) }
      .accessibilityLabel(working.accessibilityLabel)
      .accessibilityValue(folded(working.expanded))
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("chats.working")
    case .chat(let chat): ChatRow(row: row, chat: chat, actions: actions, words: words)
    case .group(let group): GroupRow(row: row, group: group, words: words)
    case .groupMore(let end):
      RycoInboxGroupEnd(
        more: end.moreLabel, close: end.closeLabel,
        closeAccessibilityLabel: end.closeAccessibilityLabel
      ) {
        core.send(ChatsShowWholeGroupCommand(rowId: end.groupId))
      } onClose: {
        UISelectionFeedbackGenerator().selectionChanged()
        shown.reveal(RowID(end.groupId))
        core.send(ChatsToggleWorkGroupCommand(rowId: end.groupId))
      }
    case .delegated(let group):
      let button = Button {
        core.send(ChatsToggleGroupCommand(hostId: group.hostId))
      } label: {
        RycoInboxGroup(group.summary, isExpanded: group.expanded, isInCard: row.card)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(group.accessibilityLabel)
      .accessibilityValue(folded(group.expanded))
      .accessibilityIdentifier("chats.delegated")
      if row.card {
        button.rycoInboxCard(isFirst: row.first, isLast: row.last)
      } else {
        button
      }
    case .outside(let outside):
      Button {
        core.send(ChatsClearScopeCommand())
      } label: {
        RycoInboxMore(outside.label, actionTitle: outside.actionLabel, hasLine: !row.first)
      }
      .buttonStyle(.rycoPress)
      .rycoInboxCard(isFirst: row.first, isLast: row.last)
      .accessibilityIdentifier("chats.outside")
    case .note(let note): RycoInboxNote(note.text).accessibilityIdentifier("chats.note")
    case .shelf(let shelf):
      foot(shelf.label, glyph: .init(shelf.shelf), trailing: .folds(isExpanded: shelf.expanded)) {
        core.send(ChatsToggleShelfCommand(shelf: shelf.shelf))
      }
      .accessibilityLabel(shelf.accessibilityLabel)
      .accessibilityValue(folded(shelf.expanded))
      .accessibilityIdentifier("chats.shelf.\(shelf.shelf.rawValue)")
    case .showMore(let more):
      foot(more.label, glyph: .chevronDown, trailing: .none) { core.send(ChatsShowMoreCommand()) }
        .accessibilityIdentifier("chats.show-more")
    case .archived(let archived):
      foot(archived.label, glyph: .archive, trailing: .opens) {
        router.open(SettingsArchivedRoute())
      }
      .accessibilityLabel(archived.accessibilityLabel)
      .accessibilityIdentifier("chats.archived")
    case .addProject(let add):
      foot(add.label, glyph: .plus, trailing: .none) { router.open(AddProjectRoute()) }
        .accessibilityIdentifier("chats.add-project")
    }
  }

  private func folded(_ isExpanded: Bool) -> String {
    isExpanded ? words.expanded : words.collapsed
  }

  private func foot(
    _ label: String, glyph: RycoLineGlyph, trailing: RycoInboxFoot.Trailing,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) { RycoInboxFoot(label, glyph: glyph, trailing: trailing) }
      .buttonStyle(.rycoPress)
  }

  @ViewBuilder private func heading(_ section: ChatsRowContentSection) -> some View {
    let heading = RycoInboxHeading(section.title, count: section.count, isTop: isTop || startsCard)
    if let project = section.project {
      RouteLink(ProjectRoute(environmentId: project.environmentId, projectId: project.projectId)) {
        heading.contentShape(Rectangle().inset(by: -5))
      }
      .buttonStyle(.rycoPress)
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("chats.project.\(project.projectId)")
    } else {
      heading
    }
  }

  /// "Needs you" keeps close to what is over it.
  private var startsCard: Bool { row.id == "section:needs-you" }
}

// MARK: - A group

/// Several chats that work together, as one row. A tap opens or closes it; the capsule goes
/// straight to the chat that waits.
private struct GroupRow: View {
  let row: ChatsRow
  let group: ChatsRowContentGroup
  let words: ChatsWords

  @Environment(RycoCore.self) private var core
  @Environment(ChatActions.self) private var runner
  @State private var swipe = RycoSwipeRowState()

  var body: some View {
    RycoSwipeRow(
      swipe, leading: group.pin.map { block($0, tone: .secondary) },
      primary: group.archive.map { block($0, tone: .primary) },
      secondary: group.settle.map { block($0, tone: .secondary) }, style: .blocks
    ) {
      RycoHoldButton(action: toggle, onHold: showDetails) {
        RycoInboxRow(
          group.title, titleHit: group.titleHit, now: group.now.map(RycoInboxRow.Now.init),
          capsule: group.waiting.map { .init($0.label, glyph: .init($0.icon)) },
          isExpanded: group.expanded, parts: group.parts.map(RycoInboxRow.Part.init))
      }
      .buttonStyle(.rycoInboxRow(group.compact ? .compact : .regular, hasLine: !row.first))
      .accessibilityLabel(group.accessibilityLabel)
      .accessibilityValue(group.expanded ? words.expanded : words.collapsed)
      .accessibilityHint(group.expanded ? "" : words.showsChats)
      .accessibilityIdentifier("chats.\(row.id)")
      .accessibilityActions {
        if let waiting = group.waiting {
          Button(waiting.accessibilityLabel) { open(waiting) }
        }
        ForEach(actions, id: \.id) { action in
          Button(action.title) { run(action) }
        }
        Button(words.showDetails, action: showDetails)
      }
      .rycoInboxCapsule({ if let waiting = group.waiting { open(waiting) } }, onHold: showDetails)
    }
  }

  /// What the hold panel offers. The capsule has its own.
  private var actions: [ChatsRowAction] {
    group.menu.filter { $0.enabled && !(group.waiting != nil && $0.icon == .approval) }
  }

  private func toggle() {
    UISelectionFeedbackGenerator().selectionChanged()
    core.send(ChatsToggleWorkGroupCommand(rowId: row.id))
  }

  private func open(_ waiting: ChatsGroupWaiting) {
    runner.open(
      environmentId: waiting.environmentId, threadId: waiting.threadId, rowId: waiting.rowId)
  }

  private func showDetails() { runner.showDetails(of: row.id, swipe: swipe) }

  private func run(_ action: ChatsRowAction) { runner.run(action, on: row.id, swipe: swipe) }

  private func block(_ action: ChatsRowAction, tone: RycoSwipeAction.Tone) -> RycoSwipeAction {
    RycoSwipeAction(
      action.shortTitle, glyph: .init(action.icon), tone: tone,
      accessibilityLabel: "\(action.title) \(group.title)", dismissesRow: action.dismisses
    ) { run(action) }
  }
}

// MARK: - A chat

/// A chat with its swipes, and what a long press shows of it.
private struct ChatRow: View {
  /// A chat inside the open group of the one that delegated it.
  private static let nestedIndent: CGFloat = 16

  let row: ChatsRow
  let chat: ChatsRowContentChat
  let actions: ChatsRowActions?
  let words: ChatsWords

  @Environment(RycoCore.self) private var core
  @Environment(ChatActions.self) private var runner
  @State private var swipe = RycoSwipeRowState()

  var body: some View {
    let swiping = RycoSwipeRow(
      swipe, resetKey: chat.resetKey, leading: actions.map { block($0.pin, tone: .secondary) },
      primary: actions?.archive.map { block($0, tone: .primary) },
      secondary: actions?.snooze.map { block($0, tone: .secondary, menu: actions?.snoozeTimes ?? []) },
      style: .blocks
    ) {
      RycoHoldButton(action: open, onHold: showDetails) {
        RycoInboxRow(
          chat.title, titleHit: chat.titleHit, isProminent: row.card,
          now: chat.now.map(RycoInboxRow.Now.init), parts: chat.parts.map(RycoInboxRow.Part.init))
      }
      .buttonStyle(
        .rycoInboxRow(kind, indent: chat.nested ? Self.nestedIndent : 0, hasLine: !row.first) {
          core.send(ChatsPressInCommand(rowId: row.id))
        }
      )
      .accessibilityLabel(chat.accessibilityLabel)
      .accessibilityIdentifier("chats.row.\(chat.threadId)")
      .accessibilityActions {
        // The swipes and the long press for whoever can do neither.
        ForEach(actions?.menu.filter(\.enabled) ?? [], id: \.id) { action in
          Button(action.title) { run(action) }
        }
        Button(words.showDetails, action: showDetails)
      }
    }
    if row.card {
      swiping.rycoInboxCard(isFirst: row.first, isLast: row.last)
    } else {
      swiping
    }
  }

  private var kind: RycoInboxRowStyle.Kind {
    if chat.member { return chat.parts.isEmpty ? .member : .compact }
    return row.card ? .card : chat.compact ? .compact : .regular
  }

  private func open() {
    runner.open(environmentId: chat.environmentId, threadId: chat.threadId, rowId: row.id)
  }

  private func showDetails() { runner.showDetails(of: row.id, swipe: swipe) }

  private func run(_ action: ChatsRowAction) { runner.run(action, on: row.id, swipe: swipe) }

  /// - Parameter menu: what holding the button offers.
  private func block(
    _ action: ChatsRowAction, tone: RycoSwipeAction.Tone, menu: [ChatsRowAction] = []
  ) -> RycoSwipeAction {
    RycoSwipeAction(
      action.shortTitle, glyph: .init(action.icon), tone: tone,
      accessibilityLabel: "\(action.title) \(chat.title)", dismissesRow: action.dismisses,
      menu: menu.map(RycoMenuAction.init), menuTitle: words.snoozeUntil,
      menuHint: words.holdForMore
    ) { id in
      if let time = menu.first(where: { $0.id == id }) { run(time) }
    } action: {
      run(action)
    }
  }
}
