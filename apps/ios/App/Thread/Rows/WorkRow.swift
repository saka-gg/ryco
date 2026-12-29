import RycoDesign
import RycoRuntime
import SwiftUI

/// What the agent did between two messages: one line that opens to its steps.
struct WorkRow: View {
  let row: ThreadRow
  let work: ThreadWork
  let steps: KeyedList<ThreadStep>

  @Environment(ThreadFeedModel.self) private var feed
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    let isOpen = feed.isOpen(row.id)
    VStack(alignment: .leading, spacing: 0) {
      Button { feed.toggle(row.id) } label: { header(isOpen: isOpen) }
        .buttonStyle(.rycoPress)
        .accessibilityLabel(work.accessibilityLabel)
        .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("thread.work")
      if isOpen { openSteps }
      if let label = work.agentsLabel {
        Button { actions.sheet = .agents } label: {
          HStack(spacing: .ryco.x1) {
            RycoSymbol("person.2", size: 11).foregroundStyle(.ryco.iconMuted)
            Text(label).rycoFont(.caption, .medium).foregroundStyle(.ryco.foregroundMuted)
          }
          .padding(.horizontal, .ryco.x2_5)
          .frame(minHeight: 28)
          .background(.ryco.subtle, in: .capsule)
          .contentShape(Rectangle().inset(by: -8))
        }
        .buttonStyle(.rycoPress)
        .padding(.leading, .ryco.x4)
        .padding(.bottom, .ryco.x1)
        .accessibilityIdentifier("thread.work.agents")
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x0_5)
  }

  private func header(isOpen: Bool) -> some View {
    HStack(spacing: .ryco.x1_5) {
      RycoSymbol(isOpen ? "chevron.down" : "chevron.right", size: 9)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 10)
      WorkSummary(labels: work.labels, trailingLabel: work.trailingLabel)
    }
    .padding(.vertical, .ryco.x1)
    .padding(.trailing, .ryco.x2)
    .frame(minHeight: 32)
    .contentShape(.rect)
  }

  private var openSteps: some View {
    let own = steps.rows.filter { $0.value.rowId == row.id }
    return VStack(alignment: .leading, spacing: .ryco.x0_5) {
      ForEach(own) { step in
        if let thought = work.thought, thought.beforeStepId == step.value.id {
          ThoughtLine(text: thought.text)
        }
        StepRow(step: step)
      }
      if let thought = work.thought, !own.contains(where: { $0.value.id == thought.beforeStepId }) {
        ThoughtLine(text: thought.text)
      }
    }
    .padding(.leading, .ryco.x3)
    .padding(.leading, .ryco.x1)
    .padding(.bottom, .ryco.x1)
  }
}

/// The longest of the core's labels that fits beside how long it took. When not even the shortest
/// does, that one wraps.
struct WorkSummary: View {
  let labels: [String]
  let trailingLabel: String

  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    // At the largest sizes a line has room for one of the two.
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x1_5))
    layout {
      ViewThatFits(in: .horizontal) {
        ForEach(labels, id: \.self) { Text($0).multilineTextAlignment(.leading) }
      }
      .rycoFont(.label)
      .foregroundStyle(.ryco.foregroundMuted)
      .frame(maxWidth: .infinity, alignment: .leading)
      Text(trailingLabel).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
        .lineLimit(1)
        .layoutPriority(1)
    }
  }
}

private struct ThoughtLine: View {
  let text: String

  var body: some View {
    Text(text).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary).lineLimit(2)
      .padding(.leading, 14 + .ryco.x2)
      .padding(.vertical, .ryco.x1)
      .accessibilityLabel("Thinking: \(text)")
  }
}

private struct StepRow: View {
  let step: KeyedRow<ThreadStep>

  @Environment(ThreadFeedModel.self) private var feed
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    let step = step.value
    let isOpen = step.expandable && feed.isOpen(step.id)
    VStack(alignment: .leading, spacing: 0) {
      Button { feed.toggle(step.id) } label: { line(step, isOpen: isOpen) }
        .buttonStyle(.rycoPress)
        // Not `.disabled`, which would dim a step that has nothing more to show.
        .allowsHitTesting(step.expandable)
        .accessibilityElement(children: .combine)
        .accessibilityRemoveTraits(step.expandable ? [] : .isButton)
        .accessibilityValue(step.expandable ? (isOpen ? "Expanded" : "Collapsed") : "")
        .accessibilityIdentifier("thread.step")
      if isOpen {
        StepDetail(
          topic: ThreadStepTopic(
            environmentId: actions.environmentId, threadId: actions.threadId, stepId: step.id)
        )
        .padding(.leading, .ryco.x5)
        .padding(.bottom, .ryco.x1)
      }
    }
  }

  private func line(_ step: ThreadStep, isOpen: Bool) -> some View {
    HStack(alignment: .top, spacing: .ryco.x2) {
      RycoSymbol(icon(step.tone), size: 12).foregroundStyle(color(step.tone))
        .frame(width: 14, height: 14)
        .padding(.top, .ryco.x0_5)
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: .ryco.x1_5) {
          Text(step.heading).rycoFont(.label, .medium).foregroundStyle(color(step.tone))
          if let status = step.statusLabel {
            Text(status)
              .rycoFont(.caption, step.failed ? .bold : .medium)
              .foregroundStyle(step.failed ? .ryco.dangerForeground : .ryco.accentStrong)
              .layoutPriority(1)
          }
        }
        if let subtitle = step.subtitle {
          Group {
            if step.subtitleIsCommand {
              Text(subtitle).rycoMono(.caption)
            } else {
              Text(subtitle).rycoFont(.caption)
            }
          }
          .foregroundStyle(.ryco.foregroundTertiary)
        }
      }
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      if step.expandable {
        RycoSymbol(isOpen ? "chevron.up" : "chevron.down", size: 10)
          .foregroundStyle(.ryco.iconMuted)
          .frame(height: 14)
          .padding(.top, .ryco.x0_5)
      }
    }
    .padding(.vertical, .ryco.x1)
    .contentShape(.rect)
  }

  private func icon(_ tone: ThreadStepTone) -> String {
    switch tone {
    case .thinking: "text.bubble"
    case .tool: "terminal"
    case .info: "info.circle"
    case .error: "exclamationmark.triangle"
    }
  }

  private func color(_ tone: ThreadStepTone) -> Color {
    switch tone {
    case .thinking, .info: .ryco.foregroundMuted
    case .tool: .ryco.foregroundSecondary
    case .error: .ryco.dangerForeground
    }
  }
}
