import RycoDesign
import RycoRuntime
import SwiftUI

/// One line of the list: a heading, a chat, or what folds others.
struct ChatsRowView: View {
  let row: KeyedRow<ChatsRow>
  let actionSets: [String: ChatsRowActions]

  @Environment(RycoCore.self) private var core

  var body: some View {
    switch row.value.content {
    case .section(let section): SectionHeading(section: section)
    case .shelf(let shelf): ShelfHeading(shelf: shelf)
    case .chat(let chat):
      ChatRow(rowId: row.value.id, chat: chat, actions: actionSets[chat.actionsId])
    case .delegated(let group): DelegatedGroup(group: group)
    case .showMore(let more):
      Button(more.label) { core.send(ChatsShowMoreCommand()) }
        .buttonStyle(ShowMoreStyle())
        .accessibilityIdentifier("chats.show-more")
    }
  }
}

private struct SectionHeading: View {
  let section: ChatsRowContentSection

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      if section.pinned {
        RycoSymbol("pin.fill", size: 11).foregroundStyle(.ryco.iconMuted)
      }
      Text("\(section.title) · \(section.count.formatted(.number.grouping(.never)))")
        .rycoFont(.footnote, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, .ryco.x5)
    .padding(.top, .ryco.x5)
    .padding(.bottom, .ryco.x2)
  }
}

private struct ShelfHeading: View {
  let shelf: ChatsRowContentShelf

  @Environment(RycoCore.self) private var core

  var body: some View {
    Button {
      core.send(ChatsToggleShelfCommand(shelf: shelf.shelf))
    } label: {
      HStack(spacing: .ryco.x2) {
        RycoSymbol(shelf.expanded ? "chevron.down" : "chevron.right", size: 13)
          .foregroundStyle(.ryco.icon)
        Text(shelf.title)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
        Spacer(minLength: 0)
        RycoCount(shelf.count)
      }
      .shelfRow()
    }
    .buttonStyle(.rycoPress(opacity: 0.7))
    .accessibilityLabel("\(shelf.title), \(shelf.count) tasks")
    .accessibilityValue(shelf.expanded ? "Expanded" : "Collapsed")
    .accessibilityIdentifier("chats.shelf.\(shelf.shelf.rawValue)")
  }
}

/// The line under a chat that folds the ones it delegated.
private struct DelegatedGroup: View {
  let group: ChatsRowContentDelegated

  @Environment(RycoCore.self) private var core

  var body: some View {
    Button {
      core.send(ChatsToggleGroupCommand(hostId: group.hostId))
    } label: {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(group.expanded ? "chevron.down" : "chevron.right", size: 11)
        RycoSymbol("arrow.triangle.branch", size: 12)
        Text(group.summary)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      .foregroundStyle(.ryco.iconMuted)
      .padding(.horizontal, .ryco.x2)
      .frame(minHeight: 36)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .ryco(.control)))
    .padding(.leading, ChatRow.nestedInset)
    .padding(.trailing, .ryco.listInset)
    .padding(.top, -.ryco.x1)
    .padding(.bottom, .ryco.x2)
    .accessibilityLabel(group.accessibilityLabel)
    .accessibilityHint(group.expanded ? "Hides them" : "Shows them")
    .accessibilityValue(group.expanded ? "Expanded" : "Collapsed")
  }
}

private struct ShowMoreStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.footnote, .medium)
      .foregroundStyle(.ryco.foregroundMuted)
      .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
      .background(
        configuration.isPressed ? .ryco.subtleStrong : .ryco.subtle, in: .ryco(.card)
      )
      .contentShape(.ryco(.card))
      .padding(.horizontal, .ryco.listInset)
      .padding(.bottom, .ryco.x2)
  }
}

// MARK: - A chat

/// A chat with its swipes and its touch-and-hold menu.
private struct ChatRow: View {
  static let nestedInset: CGFloat = 36

  let rowId: String
  let chat: ChatsRowContentChat
  let actions: ChatsRowActions?

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(ChatActions.self) private var runner
  @State private var swipe = RycoSwipeRowState()

  var body: some View {
    RycoSwipeRow(
      swipe, resetKey: chat.resetKey, leading: pin, primary: archive, secondary: snooze,
      margins: EdgeInsets(
        top: 0, leading: chat.nested ? Self.nestedInset : .ryco.listInset, bottom: .ryco.x2,
        trailing: .ryco.listInset)
    ) {
      Button(action: open) { ChatCard(chat: chat) }
        .buttonStyle(.rycoCard { core.send(ChatsPressInCommand(rowId: rowId)) })
        .accessibilityLabel(chat.accessibilityLabel)
        .accessibilityIdentifier("chats.row.\(chat.threadId)")
        .contentShape(.contextMenuPreview, .ryco(.card))
        .contextMenu {
          if let menu = actions?.menu {
            RycoMenuItems(menu.map(RycoMenuAction.init), onSelect: run)
          }
        }
    }
  }

  private func open() {
    core.send(ChatsOpenedCommand(rowId: rowId))
    router.open(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
  }

  /// Runs an entry of the menu or of the swipe's Snooze.
  private func run(_ id: String) {
    guard let action = ((actions?.menu ?? []) + (actions?.snooze ?? [])).first(where: { $0.id == id })
    else { return }
    runner.run(action, on: rowId, swipe: swipe)
  }

  private var pin: RycoSwipeAction? {
    actions.map { actions in
      let title = actions.pinned ? "Unpin" : "Pin"
      return RycoSwipeAction(
        title, systemImage: actions.pinned ? "pin.slash" : "pin", tone: .accent,
        accessibilityLabel: "\(title) \(chat.title)"
      ) { runner.run(actions.pin, on: rowId, swipe: swipe) }
    }
  }

  private var archive: RycoSwipeAction? {
    actions?.archive.map { action in
      RycoSwipeAction(
        "Archive", systemImage: "archivebox", tone: .primary,
        accessibilityLabel: "Archive \(chat.title)", dismissesRow: action.dismisses
      ) { runner.run(action, on: rowId, swipe: swipe) }
    }
  }

  private var snooze: RycoSwipeAction? {
    guard let entries = actions?.snooze, !entries.isEmpty else { return nil }
    return RycoSwipeAction(
      "Snooze", systemImage: "clock", tone: .secondary,
      accessibilityLabel: "Choose when to snooze \(chat.title)",
      menu: entries.map(RycoMenuAction.init), menuTitle: "Snooze until", onSelect: run)
  }
}

extension RycoMenuAction {
  init(_ action: ChatsRowAction) {
    self.init(id: action.id, title: action.title, isDisabled: !action.enabled)
  }
}

/// What a chat's card says.
private struct ChatCard: View {
  let chat: ChatsRowContentChat

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      titleLine
      if let parent = chat.parentTitle {
        HStack(spacing: .ryco.x1) {
          RycoSymbol("arrow.turn.left.up", size: 10).foregroundStyle(.ryco.iconSubtle)
          Text("from \(parent)")
            .rycoFont(.caption)
            .foregroundStyle(.ryco.foregroundTertiary)
            .lineLimit(1)
        }
        .padding(.leading, .ryco.x4)
        .padding(.top, -.ryco.x1)
      }
      projectLine
      workspaceLine
      if chat.status != nil || chat.woke || chat.roleLabel != nil || chat.queue != nil
        || chat.snoozed != nil
      {
        statusLine
      }
    }
  }

  private var titleLine: some View {
    HStack(alignment: .top, spacing: .ryco.x2) {
      StatusDot(state: chat.state, woke: chat.woke).padding(.top, .ryco.x1_5)
      Text(chat.title)
        .rycoFont(size: 15, lineHeight: 20, .medium)
        .foregroundStyle(.ryco.foreground)
        .multilineTextAlignment(.leading)
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(chat.timeLabel)
        .rycoFont(.caption)
        .monospacedDigit()
        .foregroundStyle(.ryco.foregroundTertiary)
        .padding(.top, .ryco.x0_5)
        .fixedSize()
    }
  }

  private var projectLine: some View {
    HStack(spacing: .ryco.x1_5) {
      if let icon = chat.projectIcon {
        ProjectIconView(icon: icon, size: 16)
      } else {
        RycoGlyphIcon(.message, size: 13)
          .foregroundStyle(.ryco.iconSubtle)
          .frame(width: 16, height: 16)
      }
      Text(chat.projectLabel)
        .rycoFont(.label, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let request = chat.changeRequest {
        RycoChangeRequestBadge(
          request.label, kind: .init(request.kind), tone: .init(request.tone),
          accessibilityLabel: request.accessibilityLabel)
      }
      RycoProviderIcon(driver: chat.providerDriver, size: 15)
        .padding(.leading, .ryco.x1)
        .accessibilityHidden(true)
    }
  }

  private var workspaceLine: some View {
    HStack(spacing: .ryco.x1_5) {
      RycoGlyphIcon(workspaceGlyph, size: 13).foregroundStyle(.ryco.iconSubtle)
      Text(chat.workspaceLabel)
        .lineLimit(1)
        .truncationMode(.middle)
        .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: .ryco.x1) {
        RycoMachineIcon(.init(chat.machineKind), size: 12)
        Text(chat.machineLabel).lineLimit(1)
      }
      .atMost(width: 120)
    }
    .rycoFont(.caption)
    .foregroundStyle(.ryco.foregroundTertiary)
  }

  /// A chat works in one plain folder: no branch glyph to imply Git.
  private var workspaceGlyph: RycoGlyph {
    switch chat.workspace {
    case .folder: .folder
    case .worktree: .gitFork
    case .original: .gitBranch
    }
  }

  private var statusLine: some View {
    RycoFlow(spacing: .ryco.x2) {
      if chat.woke {
        Text("Woke").rycoFont(.label, .medium).foregroundStyle(.ryco.warning)
      }
      if let status = chat.status {
        Text(status).rycoFont(.label, .medium).foregroundStyle(chat.state.textColor)
      }
      if let role = chat.roleLabel { note(role) }
      if let queue = chat.queue { RycoFollowUpQueueMark(queue.label, isHeld: queue.held) }
      if let snoozed = chat.snoozed { note(snoozed) }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
  }
}

extension View {
  /// As wide as the content, up to a limit.
  func atMost(width: CGFloat) -> some View {
    frame(maxWidth: width, alignment: .leading).fixedSize(horizontal: true, vertical: false)
  }
}

private struct StatusDot: View {
  let state: ChatsRowState
  let woke: Bool

  var body: some View {
    Group {
      if woke {
        Circle().fill(.ryco.warning)
      } else {
        switch state {
        case .needsInput, .limited: Circle().fill(.ryco.warning)
        case .deliveryUnknown, .error: Circle().fill(.ryco.dangerForeground)
        case .working, .connecting: Circle().fill(.ryco.accent)
        case .reconnecting: Circle().strokeBorder(.ryco.warning, lineWidth: 2)
        case .offline, .idle: Circle().strokeBorder(.ryco.foregroundTertiary, lineWidth: 1)
        case .settled: Circle().fill(.ryco.foregroundTertiary)
        }
      }
    }
    .frame(width: 8, height: 8)
  }
}

extension ChatsRowState {
  fileprivate var textColor: Color {
    switch self {
    case .needsInput, .reconnecting, .limited: .ryco.warning
    case .deliveryUnknown, .error: .ryco.dangerForeground
    case .working, .connecting: .ryco.accentStrong
    case .offline, .idle, .settled: .ryco.foregroundTertiary
    }
  }
}

extension RycoChangeRequestBadge.Kind {
  fileprivate init(_ kind: ChatsChangeRequestKind) {
    switch kind {
    case .pullRequest: self = .pullRequest
    case .issue: self = .issue
    case .workItem: self = .workItem
    }
  }
}

extension RycoChangeRequestBadge.Tone {
  fileprivate init(_ tone: ChatsChangeRequestTone) {
    switch tone {
    case .open: self = .open
    case .draft: self = .draft
    case .merged: self = .merged
    case .closed: self = .closed
    case .neutral: self = .neutral
    }
  }
}
