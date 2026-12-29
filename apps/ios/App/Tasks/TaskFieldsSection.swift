import RycoDesign
import RycoRuntime
import SwiftUI

/// The task's priority, assignee, due day, project and thread group.
struct TaskFieldsSection: View {
  let target: TasksDetailTopic
  let store: TopicStore<TasksDetailTopic>
  let task: TasksDetail

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var showsDays = false

  var body: some View {
    RycoListSection(words.moreDetails) {
      priority
      if let assignee = task.assignee { AssigneeRow(target: target, assignee: assignee) }
      due
      project
      if let group = task.group { GroupRow(target: target, store: store, group: group) }
    }
  }

  private var priority: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      TaskFieldTitle(words.priority)
      RycoSegmentedControl(
        task.priorities.map { RycoChoice($0.label, value: $0.priority) },
        selection: Binding {
          task.priority
        } set: {
          core.send(
            TasksSetPriorityCommand(
              environmentId: target.environmentId, taskId: target.taskId, priority: $0))
        }
      )
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("task.priority")
    }
    .taskField()
  }

  private var due: some View {
    VStack(spacing: 0) {
      Button {
        // The keyboard would cover the days.
        UIApplication.shared.endEditing()
        withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
          showsDays.toggle()
        }
      } label: {
        RycoListRow(words.due, value: task.due.label) {
          RycoSymbol(showsDays ? "chevron.up" : "chevron.down", size: 11)
            .foregroundStyle(.ryco.iconMuted)
        }
      }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
      .accessibilityValue(task.due.label)
      .accessibilityHint(showsDays ? words.hideDays : words.showDays)
      .accessibilityIdentifier("task.due")
      if showsDays { DueDays(target: target, due: task.due).transition(.opacity) }
    }
  }

  private var project: some View {
    let isLocked = task.project.locked != nil
    // Beside its title, the name would be cut to a few letters.
    let isBelow = textSize.isAccessibilitySize
    let name = task.project.label
    return RycoMenu(task.project.choices.map(RycoMenuAction.init), title: words.project) {
      core.send(
        TasksSetProjectCommand(
          environmentId: target.environmentId, taskId: target.taskId, project: $0))
    } label: {
      RycoListRow(
        words.project,
        detail: isBelow
          ? [name, task.project.locked].compactMap(\.self).joined(separator: "\n")
          : task.project.locked,
        value: isBelow ? nil : name
      ) {
        if !isLocked {
          RycoSymbol("chevron.up.chevron.down", size: 14, weight: .semibold)
            .foregroundStyle(.ryco.iconSubtle)
        }
      }
    }
    .disabled(isLocked)
    .accessibilityIdentifier("task.project")
  }
}

private struct TaskFieldTitle: View {
  private let title: String

  init(_ title: String) { self.title = title }

  var body: some View {
    Text(title).rycoFont(size: 17, lineHeight: 23).foregroundStyle(.ryco.foreground)
  }
}

extension View {
  fileprivate func taskField() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
  }

  fileprivate func taskFieldNote() -> some View {
    rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
  }

  /// A word that does something, tall enough for a finger.
  fileprivate func taskWord(_ color: Color, _ weight: RycoFontWeight = .medium) -> some View {
    rycoFont(size: 15, weight)
      .foregroundStyle(color)
      .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
      .contentShape(.rect)
      .buttonStyle(.rycoPress)
  }
}

// MARK: - Due

/// The next few days, and a month to pick any other from.
private struct DueDays: View {
  let target: TasksDetailTopic
  let due: TasksDue

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(\.calendar) private var calendar
  @State private var picks = 0

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      RycoFlow(spacing: .ryco.x2, lineSpacing: 0) {
        ForEach(due.choices, id: \.id) { choice in
          Button {
            picks += 1
            core.send(
              TasksSetDueCommand(
                environmentId: target.environmentId, taskId: target.taskId, choice: choice.id))
          } label: {
            Text(choice.title)
              .rycoFont(.label, .medium)
              .foregroundStyle(color(of: choice))
              .padding(.horizontal, .ryco.x3)
              .frame(minHeight: 32)
              .background(choice.selected ? .ryco.primary : .ryco.subtle, in: .capsule)
              .frame(minHeight: .ryco.touchTarget)
              .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .accessibilityAddTraits(choice.selected ? .isSelected : [])
          .accessibilityIdentifier("task.due.\(choice.id)")
        }
      }
      MultiDatePicker(words.due, selection: days)
        .tint(.ryco.accent)
        // The core's days are Gregorian, whatever calendar the phone shows elsewhere.
        .environment(\.calendar, gregorian)
        .accessibilityIdentifier("task.due.days")
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.bottom, .ryco.x3)
    .sensoryFeedback(.selection, trigger: picks)
  }

  private var gregorian: Calendar {
    var gregorian = Calendar(identifier: .gregorian)
    gregorian.locale = calendar.locale
    gregorian.timeZone = calendar.timeZone
    gregorian.firstWeekday = calendar.firstWeekday
    return gregorian
  }

  private func color(of choice: TasksChoice) -> Color {
    if choice.id == "none" { return .ryco.dangerForeground }
    return choice.selected ? .ryco.primaryForeground : .ryco.foreground
  }

  /// A picker of one day that can also show none, which `DatePicker` cannot.
  private var days: Binding<Set<DateComponents>> {
    let chosen = due.day.map { DateComponents(year: $0.year, month: $0.month, day: $0.day) }
    return Binding {
      Set([chosen].compactMap(\.self))
    } set: { picked in
      let picked = picked.compactMap { day -> (Int, Int, Int)? in
        guard let year = day.year, let month = day.month, let number = day.day else { return nil }
        return (year, month, number)
      }
      let new = picked.first { $0 != (chosen?.year, chosen?.month, chosen?.day) }
      guard let (year, month, day) = new else { return }
      picks += 1
      core.send(
        TasksSetDueDayCommand(
          environmentId: target.environmentId, taskId: target.taskId, year: year, month: month,
          day: day))
    }
  }
}

// MARK: - Assignee

private struct AssigneeRow: View {
  let target: TasksDetailTopic
  let assignee: TasksAssignee

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      if textSize.isAccessibilitySize {
        TaskFieldTitle(words.assignee)
        name(.leading)
        editButton
      } else {
        HStack(spacing: .ryco.x3) {
          TaskFieldTitle(words.assignee)
          name(.trailing)
          editButton
        }
      }
      if let edit = assignee.edit { AssigneeEditor(target: target, edit: edit) }
      Text(assignee.detail).taskFieldNote()
    }
    .taskField()
  }

  private func name(_ edge: HorizontalAlignment) -> some View {
    Text(assignee.label)
      .rycoFont(size: 15, lineHeight: 20)
      .foregroundStyle(.ryco.foregroundMuted)
      .lineLimit(textSize.isAccessibilitySize ? 4 : 2)
      .multilineTextAlignment(edge == .leading ? .leading : .trailing)
      .frame(maxWidth: .infinity, alignment: Alignment(horizontal: edge, vertical: .center))
      .accessibilityIdentifier("task.assignee")
  }

  @ViewBuilder private var editButton: some View {
    if assignee.canEdit, assignee.edit == nil {
      Button(words.edit) {
        core.send(
          TasksEditAssigneeCommand(environmentId: target.environmentId, taskId: target.taskId))
      }
      .taskWord(.ryco.accent)
      .accessibilityLabel(words.editAssignee)
      .accessibilityIdentifier("task.assignee.edit")
    }
  }
}

private struct AssigneeEditor: View {
  let target: TasksDetailTopic
  let edit: TasksAssigneeEdit

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @State private var text: String
  @FocusState private var isFocused: Bool

  init(target: TasksDetailTopic, edit: TasksAssigneeEdit) {
    self.target = target
    self.edit = edit
    _text = State(initialValue: edit.text)
  }

  var body: some View {
    RycoTextField(words.assigneePlaceholder, text: $text)
      .autocorrectionDisabled()
      .submitLabel(.done)
      .focused($isFocused)
      .onAppear { isFocused = true }
      .onChange(of: text) {
        text = text.cut(to: edit.maxLength)
      }
      .onSubmit { if edit.canSave { save(text) } }
      .disabled(!edit.canSave)
      .accessibilityLabel(words.assigneeLabel)
      .accessibilityIdentifier("task.assignee.field")
    if edit.saving {
      Text(words.saving).taskFieldNote()
    } else if let problem = edit.problem {
      Text(problem).rycoFont(.caption).foregroundStyle(.ryco.warning)
    }
    HStack(spacing: .ryco.x5) {
      Button(words.cancel) {
        core.send(
          TasksCancelAssigneeCommand(environmentId: target.environmentId, taskId: target.taskId))
      }
      .taskWord(.ryco.foregroundMuted, .regular)
      .disabled(edit.saving)
      Spacer(minLength: 0)
      if edit.canClear {
        Button(words.clear) { save("") }
          .taskWord(.ryco.dangerForeground, .regular)
          .accessibilityLabel(words.clearAssignee)
      }
      if edit.canSave {
        Button(words.save) { save(text) }
          .taskWord(.ryco.accent)
          .accessibilityLabel(words.saveAssignee)
          .accessibilityIdentifier("task.assignee.save")
      }
    }
  }

  private func save(_ text: String) {
    core.send(
      TasksSaveAssigneeCommand(
        environmentId: target.environmentId, taskId: target.taskId, text: text))
  }
}

// MARK: - Thread group

/// Whether the task's chats show together, and which ones.
private struct GroupRow: View {
  let target: TasksDetailTopic
  let store: TopicStore<TasksDetailTopic>
  let group: TasksGroup

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      TaskFieldTitle(words.threadGroup)
      RycoSegmentedControl(
        group.choices.map { RycoChoice($0.label, value: $0.choice) },
        selection: Binding {
          group.choice
        } set: {
          core.send(
            TasksSetThreadGroupCommand(
              environmentId: target.environmentId, taskId: target.taskId, choice: $0))
        }
      )
      .disabled(!group.canEdit)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("task.group")
      Text(group.detail).taskFieldNote()
      if let label = group.editorLabel {
        Button(label) {
          core.send(
            TasksToggleGroupEditorCommand(
              environmentId: target.environmentId, taskId: target.taskId))
        }
        .taskWord(.ryco.accent)
        .accessibilityValue(group.editor == nil ? words.collapsed : words.expanded)
        .accessibilityIdentifier("task.group.edit")
      }
      if let editor = group.editor {
        GroupEditor(target: target, store: store, editor: editor, canEdit: group.canEdit)
      }
    }
    .taskField()
  }
}

private struct GroupEditor: View {
  let target: TasksDetailTopic
  let store: TopicStore<TasksDetailTopic>
  let editor: TasksGroupEditor
  let canEdit: Bool

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @State private var query = ""

  var body: some View {
    if let note = editor.note { Text(note).taskFieldNote() }
    ForEach(store.lists.groupMembers.rows) { row in
      let member = row.value
      HStack(spacing: 0) {
        GroupThreadLabel(title: member.title, detail: member.detail)
        change("arrow.up", member.moveUpLabel, .up, of: member.id, isOn: member.canMoveUp)
        change(
          "arrow.down", member.moveDownLabel, .down, of: member.id, isOn: member.canMoveDown)
        change("minus.circle", member.unlinkLabel, .remove, of: member.id)
      }
      .overlay(alignment: .top) { line }
    }
    if !editor.full {
      RycoTextField(words.searchThreads, text: $query)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .onChange(of: query) {
          core.send(
            TasksSearchGroupThreadsCommand(
              environmentId: target.environmentId, taskId: target.taskId, query: query))
        }
        .accessibilityLabel(words.findThread)
        .accessibilityIdentifier("task.group.search")
    }
    Text(editor.searchNote).taskFieldNote()
    ForEach(store.lists.groupSuggestions.rows) { row in
      let suggestion = row.value
      Button {
        edit(suggestion.id, .add)
      } label: {
        HStack(spacing: .ryco.x2) {
          RycoSymbol("plus.circle", size: 17).foregroundStyle(.ryco.foreground)
          GroupThreadLabel(title: suggestion.title, detail: suggestion.detail)
        }
        .padding(.vertical, .ryco.x1)
        .frame(minHeight: 48)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .disabled(!canEdit)
      .overlay(alignment: .top) { line }
      .accessibilityLabel(suggestion.accessibilityLabel)
      .accessibilityIdentifier("task.group.suggestion")
    }
    if let note = editor.emptyNote { Text(note).taskFieldNote() }
  }

  private var line: some View { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }

  private func change(
    _ symbol: String, _ label: String, _ kind: TasksGroupEdit, of id: String, isOn: Bool = true
  ) -> some View {
    let isEnabled = canEdit && isOn
    return Button {
      edit(id, kind)
    } label: {
      RycoSymbol(symbol, size: 16)
        .foregroundStyle(.ryco.foreground)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.25)
    .accessibilityLabel(label)
  }

  private func edit(_ id: String, _ kind: TasksGroupEdit) {
    core.send(
      TasksEditGroupCommand(
        environmentId: target.environmentId, taskId: target.taskId, id: id, edit: kind))
  }
}

private struct GroupThreadLabel: View {
  let title: String
  let detail: String

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(title).rycoFont(size: 14, lineHeight: 19).foregroundStyle(.ryco.foreground).lineLimit(2)
      Text(detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
