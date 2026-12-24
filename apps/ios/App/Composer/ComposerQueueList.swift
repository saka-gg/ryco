import RycoDesign
import RycoRuntime
import SwiftUI

/// Messages waiting for the running turn.
struct ComposerQueueList: View {
  let model: ComposerModel

  var body: some View {
    let rows = model.queue.lists.rows.rows
    if let state = model.queue.state, !rows.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        header(state, count: rows.count).padding(.bottom, .ryco.x1)
        ForEach(rows) { row in
          QueuedMessage(model: model, row: row.value, steerRestarts: state.steerRestarts)
        }
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2)
      .rycoSurface(.ryco.subtle.opacity(0.7), border: .ryco.border)
      // The conversation scrolls under it.
      .background(.ryco.screen, in: .ryco(.card))
      .padding(.horizontal, .ryco.x4)
      .padding(.bottom, .ryco.x1)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("composer.queue")
    }
  }

  private func header(_ state: ComposerQueueTopic.State, count: Int) -> some View {
    HStack(spacing: .ryco.x2) {
      Text("\(state.title) · \(count)")
        .rycoFont(.caption, .bold)
        .textCase(.uppercase)
        .fixedSize()
        .accessibilityIdentifier("composer.queue.title")
      Text(state.detail ?? "")
        .rycoFont(.caption)
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
      if state.canResume || state.canPause {
        Button(state.canResume ? "Resume" : "Pause") { model.pauseQueue(!state.canResume) }
          .buttonStyle(QueueTextButton(height: 32))
          .accessibilityLabel(state.canResume ? "Resume queued messages" : "Pause queued messages")
          .accessibilityIdentifier("composer.queue.pause")
      }
    }
    .foregroundStyle(.ryco.foregroundMuted)
    .frame(minHeight: 32)
  }
}

private struct QueuedMessage: View {
  let model: ComposerModel
  let row: ComposerQueueRow
  let steerRestarts: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      // The controls go under a long message, as they would wrap.
      ViewThatFits(in: .horizontal) {
        HStack(spacing: .ryco.x2) {
          text.lineLimit(1).fixedSize()
          Spacer(minLength: 0)
          controls
        }
        VStack(alignment: .leading, spacing: 0) {
          text.lineLimit(4)
          controls.frame(maxWidth: .infinity, alignment: .trailing)
        }
      }
      if let problem = row.problem {
        Text(problem).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      }
      if let retry = row.retry {
        Button(retry.title) { model.change(row, .retry) }
          .rycoFont(.footnote, .bold)
          .foregroundStyle(.ryco.foreground)
          .buttonStyle(.rycoPress)
          .accessibilityLabel(retry.accessibilityLabel)
      }
    }
    .padding(.vertical, .ryco.x1)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("composer.queue.row")
  }

  private var text: some View {
    Text(row.text).rycoFont(.footnote).foregroundStyle(.ryco.foreground)
  }

  @ViewBuilder private var controls: some View {
    HStack(spacing: .ryco.x2) {
      if row.status == .queuing {
        note("Queuing…")
      } else if row.editing {
        note("Editing")
        Button("Cancel") { model.cancelEdit() }
          .buttonStyle(QueueTextButton(height: 36))
          .accessibilityLabel("Cancel editing queued message")
      } else {
        steer
        symbol("pencil", size: 15, row.editUnavailable ?? "Edit queued message", .edit)
          .disabled(row.editUnavailable != nil)
      }
      if row.canMoveUp || row.canMoveDown {
        HStack(spacing: 0) {
          symbol("chevron.up", size: 13, width: 28, "Move queued message up", .moveUp)
            .disabled(!row.canMoveUp || row.editing)
          symbol("chevron.down", size: 13, width: 28, "Move queued message down", .moveDown)
            .disabled(!row.canMoveDown || row.editing)
        }
      }
      if row.status != .queuing {
        symbol("xmark", size: 15, "Remove queued message", .remove)
          .disabled(!row.canRemove || row.editing)
      }
    }
    .fixedSize()
  }

  private var steer: some View {
    let isSteering = row.status == .steering
    return Button {
      model.change(row, .steer)
    } label: {
      HStack(spacing: .ryco.x1) {
        RycoSymbol("arrow.turn.left.up", size: 14)
          .foregroundStyle(isSteering ? Color.ryco.iconSubtle : .ryco.icon)
        Text(isSteering ? "Steering…" : "Steer")
          .rycoFont(.label, .bold)
          .foregroundStyle(.ryco.foreground)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(height: 36)
      .background(.ryco.subtleStrong, in: .capsule)
      .contentShape(.capsule)
    }
    .buttonStyle(QueueButton())
    .disabled(row.steerUnavailable != nil || isSteering)
    .accessibilityLabel(
      row.steerUnavailable
        ?? (isSteering
          ? "Steering queued message"
          : steerRestarts
            ? "Stop the running turn and send this queued message next"
            : "Steer queued message into active turn"))
    .accessibilityIdentifier("composer.queue.steer")
  }

  private func note(_ text: String) -> some View {
    Text(text).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
  }

  private func symbol(
    _ name: String, size: CGFloat, width: CGFloat = 36, _ label: String,
    _ action: ComposerQueueAction
  ) -> some View {
    Button {
      model.change(row, action)
    } label: {
      RycoSymbol(name, size: size)
        .foregroundStyle(.ryco.iconSubtle)
        .frame(width: width, height: 36)
        .contentShape(.rect)
    }
    .buttonStyle(QueueButton(fill: .ryco.subtleStrong))
    .accessibilityLabel(label)
    .accessibilityIdentifier("composer.queue.\(action.rawValue)")
  }
}

extension ComposerQueueRetry {
  fileprivate var title: String {
    switch self {
    case .retry: "Retry"
    case .review: "Review and retry"
    case .sendAgain: "Send again"
    }
  }

  fileprivate var accessibilityLabel: String {
    switch self {
    case .retry: "Retry queued message"
    case .review: "Review and retry queued message"
    case .sendAgain: "Send the held queued message again"
    }
  }
}

private struct QueueButton: ButtonStyle {
  var fill: Color?
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background {
        if configuration.isPressed, let fill { Capsule().fill(fill) }
      }
      .opacity(isEnabled ? (configuration.isPressed && fill == nil ? 0.7 : 1) : 0.4)
  }
}

private struct QueueTextButton: ButtonStyle {
  let height: CGFloat

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.label, .bold)
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x2)
      .frame(height: height)
      .contentShape(.capsule)
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}
