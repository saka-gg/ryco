import RycoDesign
import RycoRuntime
import SwiftUI

/// One file's diff, with the way to the files around it.
struct DiffScreen: View {
  let target: ReviewTarget
  let scope: String
  @State private var file: String

  @Environment(RycoCore.self) private var core

  init(target: ReviewTarget, scope: String, file: String) {
    self.target = target
    self.scope = scope
    _file = State(initialValue: file)
  }

  var body: some View {
    TopicReader(SettingsLookTopic()) { _, look in
      TopicReader(target.file(file, in: scope), isSteady: true) { store, state in
        let labels = DiffLabels(state.labels)
        let neighbours = DiffNeighbours(
          previous: state.previousFile != nil, next: state.nextFile != nil)
        VStack(spacing: 0) {
          DiffHeader(
            path: state.path, detail: state.detail, additions: state.additions,
            deletions: state.deletions)
          Divider().overlay(Color.ryco.border)
          content(
            state, diff: store.lists.diff.rows.first?.value.value, wraps: look.wrapsCode,
            labels: labels, neighbours: neighbours
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          Divider().overlay(Color.ryco.border)
          DiffTurns(labels: labels, neighbours: neighbours, turn: { turn($0, state) }) {
            RycoHeaderIconButton(
              labels.wrap, systemImage: "arrow.turn.down.left", isActive: look.wrapsCode
            ) {
              core.send(ReviewSetWrapsLinesCommand(wraps: !look.wrapsCode))
            }
            .accessibilityIdentifier("diff.wrap")
          }
        }
        .navigationTitle(state.name)
        .toolbar {
          ToolbarItem(placement: .primaryAction) {
            DiffMenu(
              labels: labels, path: state.path, wraps: look.wrapsCode,
              patch: state.canShare ? { await patch(state) } : nil)
          }
        }
      }
    }
    .navigationTitle((file as NSString).lastPathComponent)
  }

  @ViewBuilder private func content(
    _ state: ReviewFileTopic.State, diff: ReviewDiff?, wraps: Bool, labels: DiffLabels,
    neighbours: DiffNeighbours
  ) -> some View {
    if let message = state.message {
      ScrollView {
        RycoEmptyState(
          message.title, detail: message.detail, variant: .plain, actionTitle: message.retryLabel
        ) {
          core.send(
            ReviewRetryFileCommand(
              environmentId: target.environmentId, threadId: target.threadId,
              projectId: target.projectId, worktreeId: target.worktreeId, scope: scope,
              file: state.path))
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x10)
      }
      .turnsDiff { turn($0, state) }
      .accessibilityIdentifier("diff.message")
    } else if let diff {
      DiffView(
        diff: DiffContent(diff), wraps: wraps, labels: labels, neighbours: neighbours,
        turn: { turn($0, state) },
        expand: { gap in
          core.send(
            ReviewExpandCommand(
              environmentId: target.environmentId, threadId: target.threadId,
              projectId: target.projectId, worktreeId: target.worktreeId, scope: scope,
              file: state.path, gap: gap))
        }
      )
      // A file opens at its top.
      .id(state.path)
    } else {
      ProgressView().tint(.ryco.spinner)
    }
  }

  private func turn(_ direction: DiffDirection, _ state: ReviewFileTopic.State) {
    if let to = direction == .next ? state.nextFile : state.previousFile { file = to }
  }

  private func patch(_ state: ReviewFileTopic.State) async -> (name: String, text: String)? {
    let command = ReviewPatchCommand(
      environmentId: target.environmentId, threadId: target.threadId, projectId: target.projectId,
      worktreeId: target.worktreeId, scope: scope, file: state.path)
    return await core.attempt(command).map { ($0.fileName, $0.text) }
  }
}
