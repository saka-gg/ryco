import RycoDesign
import RycoRuntime
import SwiftUI

/// One line of the list: a heading, a task, a group and its chats, or what folds the done ones.
struct TasksRowView: View {
  let row: KeyedRow<TasksRow>
  /// The days a task's Due menu offers.
  let dueChoices: [RycoMenuAction]

  @Environment(RycoCore.self) private var core

  var body: some View {
    let id = row.value.id
    switch row.value.content {
    case .heading(let heading): SectionHeading(heading: heading)
    case .task(let task): TaskRow(rowId: id, task: task, dueChoices: dueChoices)
    case .more(let more):
      Button(more.label) { core.send(TasksToggleAllDoneCommand()) }
        .rycoFont(.label, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
        .contentShape(.rect)
        .buttonStyle(.rycoPress)
        .padding(.horizontal, .ryco.listInset)
        .accessibilityIdentifier("tasks.show-done")
    case .group(let group): GroupHeading(rowId: id, group: group)
    case .member(let member): GroupMember(rowId: id, member: member)
    }
  }
}

private struct SectionHeading: View {
  let heading: TasksRowContentHeading

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Text(heading.title)
        .rycoCapsLabel()
        .foregroundStyle(heading.isToday ? .ryco.foreground : .ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
      Text(heading.count, format: .number.grouping(.never))
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundTertiary)
    }
    .padding(.horizontal, .ryco.x5)
    .padding(.top, .ryco.x5)
    .padding(.bottom, .ryco.x1_5)
  }
}

// MARK: - A task

/// A task in its section's card, with its swipes.
private struct TaskRow: View {
  let rowId: String
  let task: TasksRowContentTask
  let dueChoices: [RycoMenuAction]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var swipe = RycoSwipeRowState()

  var body: some View {
    RycoSwipeRow(
      swipe, leading: task.readOnly ? nil : check, primary: task.readOnly ? nil : delete,
      secondary: task.readOnly || task.done ? nil : due,
      margins: EdgeInsets(
        top: 0, leading: .ryco.listInset, bottom: 0, trailing: .ryco.listInset),
      corners: .rycoCard(isFirst: task.isFirst, isLast: task.isLast)
    ) {
      content
        // An offline machine's task shows as it was last read, and cannot change.
        .opacity(task.readOnly ? 0.5 : 1)
        .background(.ryco.card)
    }
  }

  private var content: some View {
    HStack(alignment: .top, spacing: 0) {
      TaskCheckbox(isChecked: task.checked, label: task.checkLabel) {
        core.send(TasksToggleRowCommand(rowId: rowId))
      }
      .disabled(task.readOnly)
      .accessibilityIdentifier("tasks.check.\(task.taskId)")
      VStack(alignment: .leading, spacing: 0) {
        if !task.isFirst { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
        if textSize.isAccessibilitySize {
          VStack(alignment: .leading, spacing: .ryco.x1) {
            summary
            state
          }
          .padding(.vertical, .ryco.x3)
        } else {
          HStack(spacing: .ryco.x2) {
            summary.padding(.vertical, .ryco.x3)
            state
          }
        }
      }
      .padding(.trailing, .ryco.x3)
    }
  }

  private var summary: some View {
    RouteLink(TaskDetailRoute(environmentId: task.environmentId, taskId: task.taskId)) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        title
          .rycoFont(size: 15, lineHeight: 20, .medium)
          .multilineTextAlignment(.leading)
          .lineLimit(textSize.isAccessibilitySize ? 6 : 2)
        if !task.checked {
          if !task.place.isEmpty || task.due != nil {
            meta.rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
              .multilineTextAlignment(.leading)
          }
          if !task.chips.isEmpty { chips }
        }
      }
      .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.6))
    .accessibilityLabel(task.accessibilityLabel)
    .accessibilityHint("Opens the task")
    .accessibilityIdentifier("tasks.row.\(task.taskId)")
  }

  private var title: Text {
    if task.checked {
      return Text(task.title).strikethrough().foregroundStyle(.ryco.foregroundTertiary)
    }
    let title = Text(task.title).foregroundStyle(.ryco.foreground)
    guard let priority = task.priority else { return title }
    let mark = Text(priority.mark).bold()
      .foregroundStyle(priority.isUrgent ? .ryco.dangerForeground : .ryco.warning)
    return Text("\(title)  \(mark)")
  }

  /// "Studio · ryco · Tomorrow"
  private var meta: Text {
    guard let due = task.due else { return Text(task.place) }
    let day = Text(due.label).foregroundStyle(due.tone.color)
    return task.place.isEmpty ? day : Text("\(task.place) · \(day)")
  }

  private var chips: some View {
    RycoFlow(spacing: .ryco.x1) {
      ForEach(Array(task.chips.enumerated()), id: \.offset) { TaskChip(chip: $0.element) }
      if let more = task.moreChips {
        Text(more)
          .rycoFont(.micro)
          .foregroundStyle(.ryco.foregroundTertiary)
          .frame(minHeight: 22)
      }
    }
    .padding(.top, .ryco.x0_5)
  }

  @ViewBuilder private var state: some View {
    if !task.checked {
      if let status = task.status {
        RycoStatusPill(status.label, tone: status.tone.pill, size: .compact).fixedSize()
      }
      if let button = task.button {
        Button(action: { openChat(button) }) {
          Text(button.label)
            .rycoFont(.label, .bold)
            .foregroundStyle(.ryco.foreground)
            .padding(.horizontal, .ryco.x3)
            .frame(minHeight: 32)
            .background(.ryco.subtle, in: .capsule)
            .frame(minHeight: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .fixedSize()
        .accessibilityLabel(button.accessibilityLabel)
        .accessibilityIdentifier("tasks.chat.\(task.taskId)")
      }
    }
  }

  private func openChat(_ button: TasksChatButton) {
    if let chat = button.opens {
      router.open(ThreadRoute(chat))
    } else if let start = button.starts {
      router.open(NewTaskRoute(start))
    }
  }

  // MARK: Swipes

  private var check: RycoSwipeAction {
    RycoSwipeAction(
      task.done ? "Reopen" : "Done", systemImage: task.done ? "arrow.uturn.backward" : "checkmark",
      tone: task.done ? .secondary : .accent, accessibilityLabel: task.checkLabel
    ) { core.send(TasksToggleRowCommand(rowId: rowId)) }
  }

  private var delete: RycoSwipeAction {
    RycoSwipeAction(
      "Delete", systemImage: "trash", tone: .danger, accessibilityLabel: "Delete \(task.title)"
    ) {
      core.send(TasksRemoveCommand(environmentId: task.environmentId, taskId: task.taskId))
    }
  }

  private var due: RycoSwipeAction {
    RycoSwipeAction(
      "Due", systemImage: "calendar", tone: .secondary,
      accessibilityLabel: "Change the due date of \(task.title)", menu: dueChoices, menuTitle: "Due"
    ) { core.send(TasksSetRowDueCommand(rowId: rowId, choice: $0)) }
  }
}

/// The round checkbox: a ring while the task is open, filled with a check when it is done.
struct TaskCheckbox: View {
  let isChecked: Bool
  let label: String
  var size: CGFloat = 22
  let onToggle: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var taps = 0

  var body: some View {
    Button {
      taps += 1
      if isChecked {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
      } else {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
      }
      onToggle()
    } label: {
      TaskRing(size: size)
        .overlay {
          if isChecked {
            Circle().fill(.ryco.success)
              .overlay {
                RycoSymbol("checkmark", size: size * 0.5, weight: .bold).foregroundStyle(.white)
              }
              .transition(.opacity.combined(with: .scale(scale: 0.6)))
          }
        }
        .rycoAnimation(.exit, value: isChecked)
        .keyframeAnimator(initialValue: 1.0, trigger: reduceMotion ? 0 : taps) { ring, scale in
          ring.scaleEffect(scale)
        } keyframes: { _ in
          LinearKeyframe(0.82, duration: 0.09)
          SpringKeyframe(1, duration: 0.3, spring: .bouncy)
        }
        .padding(.horizontal, (.ryco.touchTarget + 6 - size) / 2)
        .padding(.vertical, 13)
        .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
    .accessibilityValue(isChecked ? "Done" : "Open")
    .accessibilityAddTraits(.isToggle)
  }
}

struct TaskRing: View {
  var size: CGFloat = 22

  var body: some View {
    Circle().strokeBorder(.ryco.foregroundTertiary, lineWidth: 1.75).frame(width: size, height: size)
  }
}

/// A link, or how many chats and files the task has.
private struct TaskChip: View {
  let chip: TasksChip

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    HStack(spacing: .ryco.x1) {
      RycoSymbol(chip.kind.symbol, size: 10).foregroundStyle(.ryco.iconSubtle)
      Text(chip.label).rycoFont(.micro).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
    }
    .padding(.horizontal, .ryco.x1_5)
    .frame(minHeight: 22)
    .background(.ryco.subtle, in: .ryco(.badge))
    .frame(maxWidth: textSize.isAccessibilitySize ? nil : 180, alignment: .leading)
  }
}

// MARK: - A group

/// A task whose chats show together, with what can be done to it while it is open.
private struct GroupHeading: View {
  let rowId: String
  let group: TasksRowContentGroup

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        core.send(TasksToggleGroupCommand(rowId: rowId))
      } label: {
        HStack(spacing: .ryco.x3) {
          VStack(alignment: .leading, spacing: .ryco.x1) {
            Text(group.title)
              .rycoFont(size: 16, lineHeight: 21, .bold)
              .foregroundStyle(.ryco.foreground)
              .lineLimit(textSize.isAccessibilitySize ? 6 : 2)
            Text(group.info).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            if let attention = group.attention {
              Text(attention).rycoFont(.caption, .medium).foregroundStyle(.ryco.warning)
            }
            if let saved = group.saved {
              Text(saved).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
            }
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          RycoSymbol(group.expanded ? "chevron.down" : "chevron.right", size: 12)
            .foregroundStyle(.ryco.iconMuted)
        }
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .frame(minHeight: 56)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityElement(children: .combine)
      .accessibilityValue(group.expanded ? "Expanded" : "Collapsed")
      .accessibilityIdentifier("tasks.group.\(group.taskId)")
      if group.expanded, let pin = group.pinLabel {
        HStack {
          RouteLink(TaskDetailRoute(environmentId: group.environmentId, taskId: group.taskId)) {
            action("Open task").frame(maxWidth: .infinity, alignment: .leading)
          }
          .accessibilityIdentifier("tasks.group.open")
          Button {
            core.send(TasksTogglePinnedCommand(rowId: rowId))
          } label: {
            action(pin)
          }
          .accessibilityIdentifier("tasks.group.pin")
        }
        .buttonStyle(.rycoPress)
        .padding(.horizontal, .ryco.x4)
        .overlay(alignment: .top) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
      }
      if let note = group.emptyNote {
        Text(note)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x4)
          .padding(.bottom, .ryco.x3)
      }
    }
    .background(
      .ryco.card,
      in: .rect(
        cornerRadii: .rycoCard(isLast: !group.expanded || group.emptyNote != nil), style: .circular))
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x3)
  }

  private func action(_ title: String) -> some View {
    Text(title)
      .rycoFont(size: 14, .medium)
      .foregroundStyle(.ryco.accent)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
  }
}

/// One chat of an open group.
private struct GroupMember: View {
  let rowId: String
  let member: TasksRowContentMember

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(Router.self) private var router

  var body: some View {
    Group {
      if let status = member.status {
        Button(action: open) {
          HStack(spacing: .ryco.x2) {
            label
            Text(status.label)
              .rycoFont(.caption, .medium)
              .foregroundStyle(status.tone.groupColor)
              .fixedSize()
            RycoSymbol("chevron.right", size: 11).foregroundStyle(.ryco.iconMuted)
          }
          .cardRow()
        }
        .buttonStyle(.rycoPress)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("tasks.member")
      } else {
        label.cardRow()
      }
    }
    .overlay(alignment: .top) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
    .background(
      .ryco.card,
      in: .rect(
        cornerRadii: .rycoCard(isFirst: false, isLast: member.isLast), style: .circular)
    )
    .padding(.horizontal, .ryco.listInset)
  }

  private var label: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(member.title)
        .rycoFont(size: 15, lineHeight: 20)
        .foregroundStyle(member.status == nil ? .ryco.foregroundTertiary : .ryco.foreground)
        .lineLimit(textSize.isAccessibilitySize ? 6 : 2)
      if !member.detail.isEmpty {
        Text(member.detail)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
      }
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func open() {
    Task {
      guard let chat = await core.attempt(TasksOpenMemberCommand(rowId: rowId))?.chat else { return }
      router.open(ThreadRoute(chat))
    }
  }
}

extension View {
  fileprivate func cardRow() -> some View {
    padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
      .contentShape(.rect)
  }
}

// MARK: - The core's words in the app's looks

extension ThreadRoute {
  init(_ chat: TasksChatTarget) {
    self.init(environmentId: chat.environmentId, threadId: chat.threadId)
  }
}

extension NewTaskRoute {
  init(_ start: TasksChatStart) {
    self.init(
      environmentId: start.environmentId, projectId: start.projectId, localTaskId: start.taskId)
  }
}

extension TasksDueTone {
  fileprivate var color: Color {
    switch self {
    case .overdue: .ryco.dangerForeground
    case .soon: .ryco.warning
    case .later: .ryco.foregroundMuted
    }
  }
}

extension TasksChipKind {
  fileprivate var symbol: String {
    switch self {
    case .pr: "arrow.triangle.pull"
    case .issue: "smallcircle.filled.circle"
    case .workItem: "ticket"
    case .branch: "arrow.triangle.branch"
    case .url: "link"
    case .chats: "bubble.left.and.bubble.right"
    case .files: "paperclip"
    }
  }
}

extension TasksChatTone {
  fileprivate var pill: RycoStatusPill.Tone {
    switch self {
    case .needsYou: .warning
    case .starting, .running: .accent
    case .failed: .danger
    case .review: .success
    case .unavailable: .neutral
    }
  }

  /// In a group only what wants attention stands out.
  fileprivate var groupColor: Color {
    switch self {
    case .needsYou: .ryco.warning
    case .failed: .ryco.dangerForeground
    case .starting, .running, .review, .unavailable: .ryco.foregroundMuted
    }
  }

  var color: Color {
    switch self {
    case .needsYou: .ryco.warning
    case .starting, .running: .ryco.accent
    case .failed: .ryco.dangerForeground
    case .review: .ryco.success
    case .unavailable: .ryco.foregroundTertiary
    }
  }
}
