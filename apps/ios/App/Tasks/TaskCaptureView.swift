import RycoDesign
import RycoRuntime
import SwiftUI

/// One opened capture, named with a new UUID.
struct TaskCapture: Identifiable {
  let id = UUID().uuidString.lowercased()
  /// The chat or pull request it was opened from; nil for the list's own.
  let origin: TasksCaptureOrigin?

  /// The stage has its card at once: the capture may say at its first breath that it cannot be.
  @MainActor init(on stage: Stage, from origin: TasksCaptureOrigin? = nil) {
    self.origin = origin
    stage.hasCard = true
  }
}

extension View {
  /// The quick capture over this screen, and then the task whose details were wanted.
  func taskCapture(_ capture: Binding<TaskCapture?>) -> some View {
    modifier(TaskCaptureCard(capture: capture))
  }
}

private struct TaskCaptureCard: ViewModifier {
  @Binding var capture: TaskCapture?

  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  /// Opens once the capture is gone: two presentations cannot overlap.
  @State private var opensNext: TasksTaskTarget?

  func body(content: Content) -> some View {
    content.rycoKeyboardCard(item: $capture, onDismiss: openNext) { shown in
      TaskWordsReader {
        TaskCaptureView(topic: TasksCaptureTopic(captureId: shown.id, origin: shown.origin)) {
          opensNext = $0
          capture = nil
        }
      }
      .composerQuestionAlert(on: stage, isInCard: true)
    }
  }

  private func openNext() {
    stage.hasCard = false
    guard let task = opensNext else { return }
    opensNext = nil
    router.open(TaskDetailRoute(environmentId: task.environmentId, taskId: task.taskId))
  }
}

/// Adds tasks one after the other, with the keyboard up at once.
struct TaskCaptureView: View {
  let topic: TasksCaptureTopic
  /// Gets the task that was added with "Details", or nil when there is nothing to capture into.
  let onClose: (TasksTaskTarget?) -> Void

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @State private var text = ""
  @State private var adds = 0
  @FocusState private var isFocused: Bool

  var body: some View {
    TopicReader(topic) { _, state in
      content(state)
        .onChange(of: state.isUnavailable, initial: true) {
          if state.isUnavailable { onClose(nil) }
        }
    }
    .sensoryFeedback(.impact(weight: .light), trigger: adds)
  }

  private func content(_ state: TasksCaptureTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(spacing: .ryco.x3) {
        TaskRing()
        field(state)
        Button {
          add(text, openDetails: false)
        } label: {
          RycoSymbol("arrow.up", size: 15, weight: .bold)
            .foregroundStyle(.ryco.primaryForeground)
            .frame(width: 36, height: 36)
            .background(.ryco.primary, in: .circle)
            .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
            .contentShape(.circle)
        }
        .buttonStyle(.rycoPress)
        .disabled(!state.canAdd)
        .opacity(state.canAdd ? 1 : 0.3)
        .accessibilityLabel(words.addTask)
        .accessibilityIdentifier("tasks.capture.add")
      }
      if let link = state.link { linkRow(link) }
      RycoFlow(spacing: .ryco.x2, lineSpacing: 0) {
        choices(state)
        Button(words.moreDetails) { add(text, openDetails: true) }
          .rycoFont(.label, .bold)
          .foregroundStyle(.ryco.accent)
          .padding(.horizontal, .ryco.x1)
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
          .buttonStyle(.rycoPress)
          .disabled(!state.canAdd)
          .opacity(state.canAdd ? 1 : 0.3)
          .accessibilityHint(words.moreDetailsHint)
          .accessibilityIdentifier("tasks.capture.details")
      }
      if let added = state.added {
        Text(added)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundTertiary)
          .accessibilityIdentifier("tasks.capture.added")
      }
    }
  }

  /// What the task will point at, and the way to have it point at nothing.
  private func linkRow(_ link: String) -> some View {
    HStack(spacing: .ryco.x2) {
      RycoSymbol("link", size: 13).foregroundStyle(.ryco.iconMuted).accessibilityHidden(true)
      Text(link)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foreground)
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("tasks.capture.link")
      Button {
        core.send(TasksCaptureDropLinkCommand(captureId: topic.captureId))
      } label: {
        RycoSymbol("xmark", size: 12, weight: .bold)
          .foregroundStyle(.ryco.iconMuted)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
          .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(words.dropLink)
      .accessibilityIdentifier("tasks.capture.drop-link")
    }
    .padding(.leading, .ryco.x3)
    .background(.ryco.subtle, in: .ryco(.control))
  }

  private func field(_ state: TasksCaptureTopic.State) -> some View {
    TextField(
      words.taskTitle, text: $text,
      prompt: Text(state.placeholder).foregroundStyle(.ryco.placeholder),
      // Of several lines, so that a pasted list stays one and Return leaves the keyboard up.
      axis: .vertical
    )
    .lineLimit(1...5)
    .rycoFont(size: 17)
    .foregroundStyle(.ryco.foreground)
    .frame(minHeight: .ryco.touchTarget)
    .submitLabel(.next)
    .focused($isFocused)
    .onAppear { isFocused = true }
    .onChange(of: text) { before, _ in
      if let typed = text.beforeReturn(since: before) {
        add(typed, openDetails: false)
        return
      }
      text = text.cut(to: state.maxLength)
      core.send(TasksCaptureTextCommand(captureId: topic.captureId, text: text))
    }
    .accessibilityLabel(words.taskTitle)
    .accessibilityHint(words.captureHint)
    .accessibilityIdentifier("tasks.capture.title")
  }

  @ViewBuilder private func choices(_ state: TasksCaptureTopic.State) -> some View {
    let id = topic.captureId
    if !state.machines.isEmpty {
      CaptureChip("machine", words.machine, symbol: "laptopcomputer", value: state.machine, isSet: true, state.machines) {
        core.send(TasksCaptureMachineCommand(captureId: id, id: $0))
      }
    }
    if !state.projects.isEmpty {
      CaptureChip(
        "project", words.project, symbol: "folder", value: state.project ?? words.project, isSet: state.project != nil,
        state.projects
      ) { core.send(TasksCaptureProjectCommand(captureId: id, id: $0)) }
    }
    CaptureChip("due", words.due, symbol: "calendar", value: state.due, isSet: state.hasDue, state.dueChoices) {
      core.send(TasksCaptureDueCommand(captureId: id, id: $0))
    }
    CaptureChip(
      "priority", words.priority, symbol: "flag", value: state.priorityLabel, isSet: state.priority != .normal,
      state.priorities.map {
        TasksChoice(id: $0.priority.rawValue, title: $0.label, selected: $0.priority == state.priority)
      }
    ) {
      guard let priority = TasksPriority(rawValue: $0) else { return }
      core.send(TasksCapturePriorityCommand(captureId: id, priority: priority))
    }
  }

  private func add(_ typed: String, openDetails: Bool) {
    guard typed.contains(where: { !$0.isWhitespace }) else {
      text = ""
      return
    }
    // At once: what is typed from here on is the next task.
    if !openDetails { text = "" }
    Task {
      let command = TasksCaptureAddCommand(
        captureId: topic.captureId, text: typed, openDetails: openDetails)
      let answer = await core.attempt(command)
      if let restore = answer.map(\.restore) ?? typed, !openDetails {
        // Before what was typed since, on a line of its own: each line is a task.
        text = text.isEmpty ? restore : "\(restore)\n\(text)"
      }
      guard let answer, answer.added else { return }
      adds += 1
      if let task = answer.opens { onClose(task) }
    }
  }
}

extension String {
  /// What was typed before the Return that made this text of `old`; nil when it was no Return but
  /// a letter or a pasted list.
  fileprivate func beforeReturn(since old: String) -> String? {
    let added = count(where: \.isNewline) - old.count(where: \.isNewline)
    guard added == 1, count == old.count + 1 || last?.isNewline == true else { return nil }
    if last?.isNewline == true { return String(dropLast()) }
    // In the middle of the text: Return adds the whole line, it does not cut it in two.
    return old
  }
}

/// What the task gets, and a menu to change it.
private struct CaptureChip: View {
  private let id: String
  private let title: String
  private let symbol: String
  private let value: String
  private let isSet: Bool
  private let choices: [TasksChoice]
  private let onSelect: (String) -> Void

  init(
    _ id: String, _ title: String, symbol: String, value: String, isSet: Bool, _ choices: [TasksChoice],
    onSelect: @escaping (String) -> Void
  ) {
    self.id = id
    self.title = title
    self.symbol = symbol
    self.value = value
    self.isSet = isSet
    self.choices = choices
    self.onSelect = onSelect
  }

  var body: some View {
    RycoMenu(choices.map(RycoMenuAction.init), title: title, onSelect: onSelect) {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(symbol, size: 12)
          .foregroundStyle(isSet ? .ryco.foreground : .ryco.iconMuted)
        Text(value)
          .rycoFont(.label, isSet ? .bold : .regular)
          .foregroundStyle(isSet ? .ryco.foreground : .ryco.foregroundMuted)
          .lineLimit(1)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: 32)
      .background(isSet ? .ryco.subtleStrong : .ryco.subtle, in: .capsule)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .accessibilityLabel(title)
    .accessibilityValue(value)
    .accessibilityIdentifier("tasks.capture.\(id)")
  }
}
