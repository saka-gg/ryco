import RycoDesign
import RycoRuntime
import SwiftUI

/// A line across the conversation: something about the chat itself changed here.
struct MarkerRow: View {
  let row: ThreadRow
  let marker: ThreadMarker

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router

  var body: some View {
    VStack(spacing: 0) {
      divider
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(marker.accessibilityLabel)
        .accessibilityHint(marker.accessibilityHint ?? "")
        .accessibilityAddTraits(marker.link == nil ? [] : .isLink)
        .accessibilityAction { openLink() }
        .accessibilityIdentifier("thread.marker")
        .padding(.vertical, .ryco.x3)
      if !marker.tasks.isEmpty { tasks }
    }
  }

  @ViewBuilder private var divider: some View {
    switch marker.kind {
    case .compaction:
      RycoDividerLabel {
        Text(row.text).rycoCapsLabel(.caption).foregroundStyle(.ryco.foregroundMuted)
      }
      .padding(.horizontal, .ryco.x6)
    case .modelSwitch:
      RycoDividerLabel {
        Text(row.text).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
      }
      .padding(.horizontal, .ryco.x6)
    case .handoff, .resumed, .relocated, .forkSession, .forkOrigin:
      RycoDividerLabel(color: lineColor) {
        Button(action: openLink) { center }
          .buttonStyle(.rycoPress)
          .allowsHitTesting(marker.link != nil)
      }
      .padding(.horizontal, .ryco.x4)
    }
  }

  private var center: some View {
    VStack(spacing: .ryco.x1) {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(icon, size: 13).foregroundStyle(tint)
        Text(row.text).rycoFont(size: 11, .medium).foregroundStyle(tint).lineLimit(2)
        if let status = marker.statusLabel {
          Text(status).rycoFont(size: 10, .medium).foregroundStyle(tint)
        }
      }
      if let to = marker.to { transition(to: to) }
      ForEach(marker.lines, id: \.self) { line in
        Text(line).rycoFont(size: 10).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: 290)
    .fixedSize(horizontal: false, vertical: true)
  }

  private func transition(to: ThreadModelEndpoint) -> some View {
    HStack(spacing: .ryco.x1) {
      if let from = marker.from {
        RycoProviderIcon(driver: from.driver, size: 13)
        Text(from.label).rycoFont(size: 11).foregroundStyle(.ryco.foregroundMuted)
        if let more = marker.moreSourcesLabel {
          Text(more).rycoFont(size: 10).foregroundStyle(.ryco.foregroundMuted)
        }
        RycoSymbol("arrow.right", size: 12).foregroundStyle(.ryco.iconMuted)
      }
      RycoProviderIcon(driver: to.driver, size: 13)
      Text(to.label).rycoFont(size: 11, .medium)
    }
    .lineLimit(1)
  }

  private var tasks: some View {
    VStack(spacing: .ryco.x1) {
      ForEach(marker.tasks, id: \.taskId) { task in
        HStack(spacing: .ryco.x1_5) {
          Text(task.text).rycoFont(size: 10).foregroundStyle(.ryco.foregroundMuted)
          if let environmentId = task.environmentId {
            RouteLink(TaskDetailRoute(environmentId: environmentId, taskId: task.taskId)) {
              Text("Open task").rycoFont(size: 10, .medium).foregroundStyle(.ryco.primary)
                .contentShape(Rectangle().inset(by: -12))
            }
            .buttonStyle(.rycoPress)
          } else if let offline = task.offlineLabel {
            Text(offline).rycoFont(size: 10).foregroundStyle(.ryco.foregroundTertiary)
          }
        }
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.top, -8)
    .padding(.bottom, .ryco.x3)
  }

  private func openLink() {
    guard let link = marker.link else { return }
    router.open(
      ThreadRoute(
        environmentId: actions.environmentId, threadId: link.threadId, messageId: link.messageId))
  }

  private var icon: String {
    switch marker.kind {
    case .relocated: "folder"
    case .resumed: "clock.arrow.circlepath"
    case .forkSession, .forkOrigin: "arrow.triangle.branch"
    case .handoff, .compaction, .modelSwitch: "arrow.left.arrow.right"
    }
  }

  private var tint: Color {
    switch marker.tone {
    case .failed: .ryco.dangerForeground
    case .warning: .ryco.warning
    case .normal: marker.link == nil ? .ryco.foregroundMuted : .ryco.primary
    }
  }

  private var lineColor: Color {
    switch marker.tone {
    case .failed: .ryco.dangerForeground.opacity(0.4)
    case .warning: .ryco.warning.opacity(0.4)
    case .normal: .ryco.border
    }
  }
}
