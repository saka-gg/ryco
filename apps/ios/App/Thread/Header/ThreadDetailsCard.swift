import RycoDesign
import RycoRuntime
import SwiftUI

/// Where the chat works, dropped from the title pill.
struct ThreadDetailsCard: View {
  let header: ThreadHeaderTopic.State
  let open: (any AppRoute) -> Void
  let show: (ThreadSheet) -> Void

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: .ryco.x2_5) {
        RycoProjectBadge(header.projectLabel, id: header.projectId, size: 34)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(header.projectLabel).rycoFont(size: 15, .bold)
          HStack(spacing: 5) {
            RycoSymbol("desktopcomputer", size: 11).foregroundStyle(.ryco.iconMuted)
            Text(header.machineLabel).rycoFont(size: 12).foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        if let badge = header.badge {
          RycoChangeRequestBadge(
            badge.label, kind: .pullRequest, tone: tone(badge.state),
            accessibilityLabel: badge.accessibilityLabel)
        }
      }
      Divider().overlay(Color.ryco.border).padding(.vertical, .ryco.x3)
      VStack(alignment: .leading, spacing: .ryco.x2_5) {
        line(
          header.branchLabel == nil ? "folder" : "arrow.triangle.branch",
          header.branchLabel ?? header.worktreeLabel,
          detail: [nil, header.worktreeLabel].contains(header.branchLabel)
            ? nil : header.worktreeLabel)
        line(statusIcon, header.statusLabel, detail: nil)
          .accessibilityIdentifier("thread.status")
      }
      if header.filesAvailable || header.reviewAvailable || header.terminalLabel != nil {
        HStack(spacing: .ryco.x1_5) {
          let (environmentId, threadId) = (actions.environmentId, actions.threadId)
          if header.filesAvailable {
            quickButton("Files", "folder") {
              open(ThreadFilesRoute(environmentId: environmentId, threadId: threadId))
            }
            .accessibilityIdentifier("thread.files")
          }
          if header.reviewAvailable {
            quickButton("Changes", "doc.text.magnifyingglass") {
              open(ThreadReviewRoute(environmentId: environmentId, threadId: threadId))
            }
          }
          if let label = header.terminalLabel {
            quickButton(label, "terminal") {
              open(ThreadTerminalRoute(environmentId: environmentId, threadId: threadId))
            }
            .accessibilityIdentifier("thread.terminal")
          }
        }
        .padding(.top, .ryco.x3)
      }
      if let git = header.sourceControl {
        quickButton(git.label, "arrow.triangle.pull") {
          open(
            ProjectSourceControlRoute(
              environmentId: actions.environmentId, projectId: git.projectId,
              worktreeId: git.worktreeId))
        }
        .padding(.top, .ryco.x2)
        .accessibilityIdentifier("thread.details.source-control")
      }
      HStack(spacing: .ryco.x1_5) {
        if header.agents != nil {
          quickButton(actions.words.agents, "person.2") { show(.agents) }
            .accessibilityIdentifier("thread.details.agents")
        }
        quickButton(actions.words.artifacts, "shippingbox") { show(.artifacts) }
          .accessibilityIdentifier("thread.details.artifacts")
      }
      .padding(.top, .ryco.x2)
      if header.scriptsAvailable || header.notesAvailable {
        HStack(spacing: .ryco.x1_5) {
          if header.scriptsAvailable {
            quickButton("Scripts", "play") { open(tool: .scripts) }
              .accessibilityIdentifier("thread.details.scripts")
          }
          if header.notesAvailable {
            quickButton("Notes", "note.text") { open(tool: .notes) }
              .accessibilityIdentifier("thread.details.notes")
          }
        }
        .padding(.top, .ryco.x2)
      }
      HStack(spacing: .ryco.x1_5) {
        quickButton(header.goal?.label ?? actions.words.goal, "scope") { show(.goal) }
          .accessibilityIdentifier("thread.details.goal")
        if let watch = header.watch {
          quickButton(watch.label, "wrench.and.screwdriver") { show(.pullRequestWatch) }
            .accessibilityLabel(watch.accessibilityLabel)
            .accessibilityIdentifier("thread.details.watch")
        }
      }
      .padding(.top, .ryco.x2)
    }
    .padding(.ryco.x3_5)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.details")
  }

  private func open(tool: ThreadMenuItemKind) {
    if let route = header.route(for: tool, in: actions) { open(route) }
  }

  private func line(_ icon: String, _ text: String, detail: String?) -> some View {
    HStack(spacing: 9) {
      RycoSymbol(icon, size: 15).foregroundStyle(.ryco.iconMuted).frame(width: 18)
      Text(text).rycoFont(size: 13.5).frame(maxWidth: .infinity, alignment: .leading)
      if let detail {
        Text(detail).rycoFont(size: 11).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .lineLimit(1)
    .accessibilityElement(children: .combine)
  }

  private func quickButton(
    _ title: String, _ icon: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 5) {
        RycoSymbol(icon, size: 13).foregroundStyle(.ryco.iconMuted)
        Text(title).rycoFont(size: 12).foregroundStyle(.ryco.foregroundSecondary)
          .lineLimit(1)
      }
      .padding(.horizontal, .ryco.x2)
      .frame(maxWidth: .infinity)
      .frame(height: 32)
      .background(.ryco.subtleStrong, in: .capsule)
      .contentShape(RycoTouchShape(.capsule))
    }
    .buttonStyle(.rycoPress)
  }

  private var statusIcon: String {
    switch header.statusTone {
    case .working: "circle.dotted"
    case .attention: "hand.raised"
    case .ready: "checkmark.circle"
    case .muted: "moon"
    }
  }

  private func tone(_ state: ThreadBadgeState) -> RycoChangeRequestBadge.Tone {
    switch state {
    case .open: .open
    case .draft: .draft
    case .merged: .merged
    case .closed: .closed
    case .neutral: .neutral
    }
  }
}

extension ThreadHeaderTopic.State {
  /// The screen a menu item leads to; nil for one that acts on the chat itself.
  @MainActor func route(for item: ThreadMenuItemKind, in chat: ThreadActions) -> (any AppRoute)? {
    switch item {
    case .scripts:
      return ThreadScriptsRoute(environmentId: chat.environmentId, threadId: chat.threadId)
    case .notes:
      return projectId.map {
        ProjectNotesRoute(
          environmentId: chat.environmentId, projectId: $0, worktreeId: worktreeId)
      }
    case .continueElsewhere:
      return ThreadContinueElsewhereRoute(
        environmentId: chat.environmentId, threadId: chat.threadId)
    case .copyProject:
      return projectId.map { CopyProjectRoute(environmentId: chat.environmentId, projectId: $0) }
    default: return nil
    }
  }
}
