import RycoDesign
import RycoRuntime
import SwiftUI

/// One opened capture, named with a new UUID.
struct TaskCapture: Identifiable {
  let id = UUID().uuidString.lowercased()
}

/// Adds tasks one after the other, with the keyboard up at once.
struct TaskCaptureView: View {
  let topic: TasksCaptureTopic
  /// Gets the task that was added with "Details", or nil when there is nothing to capture into.
  let onClose: (TasksTaskTarget?) -> Void

  @Environment(RycoCore.self) private var core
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
          add(openDetails: false)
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
        .accessibilityLabel("Add task")
        .accessibilityIdentifier("tasks.capture.add")
      }
      RycoFlow(spacing: .ryco.x2, lineSpacing: 0) {
        choices(state)
        Button("Details") { add(openDetails: true) }
          .rycoFont(.label, .bold)
          .foregroundStyle(.ryco.accent)
          .padding(.horizontal, .ryco.x1)
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
          .buttonStyle(.rycoPress)
          .disabled(!state.canAdd)
          .opacity(state.canAdd ? 1 : 0.3)
          .accessibilityHint("Adds the task and opens it for notes, links and files")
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

  private func field(_ state: TasksCaptureTopic.State) -> some View {
    TextField(
      "Task title", text: $text,
      prompt: Text(state.placeholder).foregroundStyle(.ryco.placeholder)
    )
    .rycoFont(size: 17)
    .foregroundStyle(.ryco.foreground)
    .frame(minHeight: .ryco.touchTarget)
    .submitLabel(.done)
    .focused($isFocused)
    .onSubmit {
      add(openDetails: false)
      isFocused = true
    }
    .onAppear { isFocused = true }
    .onChange(of: text) {
      if text.count > state.maxLength { text = String(text.prefix(state.maxLength)) }
      core.send(TasksCaptureTextCommand(captureId: topic.captureId, text: text))
    }
    .accessibilityLabel("Task title")
    .accessibilityHint("Type #project or @friday to file it")
    .accessibilityIdentifier("tasks.capture.title")
  }

  @ViewBuilder private func choices(_ state: TasksCaptureTopic.State) -> some View {
    let id = topic.captureId
    if !state.machines.isEmpty {
      CaptureChip("Machine", symbol: "laptopcomputer", value: state.machine, isSet: true, state.machines) {
        core.send(TasksCaptureMachineCommand(captureId: id, id: $0))
      }
    }
    if !state.projects.isEmpty {
      CaptureChip(
        "Project", symbol: "folder", value: state.project ?? "Project", isSet: state.project != nil,
        state.projects
      ) { core.send(TasksCaptureProjectCommand(captureId: id, id: $0)) }
    }
    CaptureChip("Due", symbol: "calendar", value: state.due, isSet: state.hasDue, state.dueChoices) {
      core.send(TasksCaptureDueCommand(captureId: id, id: $0))
    }
    CaptureChip(
      "Priority", symbol: "flag", value: state.priorityLabel, isSet: state.priority != .normal,
      state.priorities.map {
        TasksChoice(id: $0.priority.rawValue, title: $0.label, selected: $0.priority == state.priority)
      }
    ) {
      guard let priority = TasksPriority(rawValue: $0) else { return }
      core.send(TasksCapturePriorityCommand(captureId: id, priority: priority))
    }
  }

  private func add(openDetails: Bool) {
    let typed = text
    Task {
      let command = TasksCaptureAddCommand(
        captureId: topic.captureId, text: typed, openDetails: openDetails)
      guard let answer = await core.attempt(command), answer.added else { return }
      adds += 1
      if let task = answer.opens {
        onClose(task)
      } else if text == typed {
        // What was typed since is the next task.
        text = ""
      }
    }
  }
}

/// What the task gets, and a menu to change it.
private struct CaptureChip: View {
  private let title: String
  private let symbol: String
  private let value: String
  private let isSet: Bool
  private let choices: [TasksChoice]
  private let onSelect: (String) -> Void

  init(
    _ title: String, symbol: String, value: String, isSet: Bool, _ choices: [TasksChoice],
    onSelect: @escaping (String) -> Void
  ) {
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
    .accessibilityIdentifier("tasks.capture.\(title.lowercased())")
  }
}
