import RycoDesign
import RycoRuntime
import SwiftUI

/// A new task in the place of its chat, until the chat has messages of its own: the task as sent,
/// what its machine does for it, and what can be done when that did not work or has to wait.
struct TaskLaunchCard: View {
  let environmentId: String
  let threadId: String
  let card: NewTaskLaunchCard

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        prompt.frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, .ryco.x8)
        VStack(alignment: .leading, spacing: .ryco.x2) {
          Text(card.status)
            .rycoFont(.footnote, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityIdentifier("launch.status")
          ForEach(card.steps, id: \.id) { StepRow(step: $0) }
          if let failure = card.failure {
            Text(failure)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.dangerForeground)
              .textSelection(.enabled)
              .accessibilityIdentifier("launch.failure")
          }
          if card.canRetry || card.editKey != nil || card.canRemove { buttons }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .rycoSurface(.ryco.card, border: .ryco.border, radius: .card)
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x6)
    }
    .accessibilityIdentifier("launch.card")
  }

  private var prompt: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(card.prompt)
        .rycoFont(.body)
        .foregroundStyle(.ryco.foreground)
        .textSelection(.enabled)
        .accessibilityIdentifier("launch.prompt")
      if let attachments = card.attachments {
        Text(attachments).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .background(.ryco.subtle, in: .ryco(.panel))
  }

  private var buttons: some View {
    RycoFlow(spacing: .ryco.x2) {
      if card.canRetry {
        Button("Retry") {
          core.send(NewTaskRetryLaunchCommand(environmentId: environmentId, threadId: threadId))
        }
        .buttonStyle(.rycoPrimary(.compact))
        .accessibilityIdentifier("launch.retry")
      }
      if let key = card.editKey {
        Button("Edit task") { router.open(NewTaskRoute(editLaunchKey: key)) }
          .buttonStyle(.rycoRowAction)
          .accessibilityIdentifier("launch.edit")
      }
      if card.canRemove {
        Button("Remove", role: .destructive) { remove() }
          .buttonStyle(.rycoRowAction)
          .accessibilityIdentifier("launch.remove")
      }
    }
    .padding(.top, .ryco.x1)
  }

  private func remove() {
    let stage = router.top
    let shown = stage.path.last
    Task {
      let removed = await core.attempt(
        NewTaskRemoveLaunchCommand(environmentId: environmentId, threadId: threadId))
      // Nothing is left of the chat to look at.
      if removed?.done == true, router.top === stage, stage.path.last == shown { router.close() }
    }
  }
}

private struct StepRow: View {
  let step: NewTaskStep

  var body: some View {
    HStack(spacing: .ryco.x3) {
      glyph.frame(width: 16)
      Text(step.label)
        .rycoFont(.footnote)
        .foregroundStyle(
          step.status == .pending || step.status == .skipped
            ? .ryco.foregroundMuted : .ryco.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var glyph: some View {
    switch step.status {
    case .running: ProgressView().controlSize(.mini).tint(.ryco.spinner)
    case .done: RycoSymbol("checkmark", size: 13).foregroundStyle(.ryco.icon)
    case .failed: RycoSymbol("xmark", size: 13).foregroundStyle(.ryco.dangerForeground)
    case .skipped: RycoSymbol("minus", size: 11).foregroundStyle(.ryco.iconSubtle)
    case .pending: RycoSymbol("circle", size: 11).foregroundStyle(.ryco.iconSubtle)
    }
  }
}

/// The tasks this phone keeps for a machine that is away, and the ones that failed.
struct WaitingTasks: View {
  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<NewTaskWaitingTopic>?

  var body: some View {
    let rows = store?.lists.rows.rows ?? []
    // A stack also appears while there is nothing in it.
    VStack(alignment: .leading, spacing: 0) {
      if !rows.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          Text("Waiting to start")
            .rycoCapsLabel()
            .foregroundStyle(.ryco.foregroundMuted)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, .ryco.x4)
            .padding(.top, .ryco.x3)
            .padding(.bottom, .ryco.x2)
          ForEach(rows) { row in
            WaitingTaskRow(task: row.value)
              .overlay(alignment: .top) {
                if row.id != rows.first?.id {
                  Rectangle().fill(.ryco.border).frame(height: 1)
                }
              }
          }
        }
        .rycoSurface(.ryco.card, border: .ryco.border, radius: .card)
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x3)
      }
    }
    .onAppear { store = store ?? core.subscribe(to: NewTaskWaitingTopic()) }
  }
}

private struct WaitingTaskRow: View {
  let task: NewTaskWaitingTask

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    RouteLink(ThreadRoute(environmentId: task.environmentId, threadId: task.threadId)) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(task.title)
          .rycoFont(.footnote, .bold)
          .foregroundStyle(.ryco.foreground)
        Text(task.detail)
          .rycoFont(.label)
          .foregroundStyle(task.failed ? .ryco.dangerForeground : .ryco.foregroundMuted)
      }
      .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x1)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.7))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("chats.waiting.\(task.threadId)")
  }
}
