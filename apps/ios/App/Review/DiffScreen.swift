import RycoDesign
import RycoRuntime
import SwiftUI

/// One file's diff, with the way to the files around it.
struct DiffScreen: View {
  let target: ReviewTarget
  let scope: String
  @State private var file: String

  @State private var finds = 0
  @State private var comment: DiffComment?
  @State private var added: RycoToast?

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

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
        .rycoToast(added) { _ in goToChat() } onDismiss: { _ in added = nil }
        .task(id: added?.id) {
          guard added != nil, (try? await Task.sleep(for: .seconds(5))) != nil else { return }
          added = nil
        }
        .sheet(item: $comment) { comment in
          DiffCommentSheet(comment: comment, words: state.commentForm) {
            await add($0, to: comment, words: state.commentForm)
          }
        }
        .navigationTitle(state.name)
        .toolbar {
          ToolbarItem(placement: .primaryAction) {
            DiffMenu(
              labels: labels, path: state.path, look: look,
              find: store.lists.diff.rows.isEmpty ? nil : { finds += 1 },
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
        },
        finds: finds,
        commenting: state.commenting.map { words in
          // What was added shows where the lines that are picked are named.
          DiffCommenting(words: .init(words), picked: { added = nil }) { from, to in
            write(state.path, from, to)
          }
        }
      )
      // A file opens at its top.
      .id(state.path)
    } else {
      ProgressView().tint(.ryco.spinner)
    }
  }

  private func write(_ file: String, _ from: DiffAnchor, _ to: DiffAnchor) {
    Task {
      let quote = await core.attempt(
        ReviewQuoteCommand(
          environmentId: target.environmentId, threadId: target.threadId,
          projectId: target.projectId, worktreeId: target.worktreeId, scope: scope, file: file,
          from: ReviewAnchor(from), to: ReviewAnchor(to)))
      guard let quote else { return }
      comment = DiffComment(
        file: file, from: from, to: to, label: quote.label, kinds: quote.kinds, text: quote.text)
    }
  }

  private func add(_ body: String, to comment: DiffComment, words: ReviewCommentForm) async {
    let answer = await core.attempt(
      ReviewCommentCommand(
        environmentId: target.environmentId, threadId: target.threadId,
        projectId: target.projectId, worktreeId: target.worktreeId, scope: scope,
        file: comment.file, from: ReviewAnchor(comment.from), to: ReviewAnchor(comment.to),
        kinds: comment.kinds, text: comment.text, body: body))
    guard let answer else { return }
    self.comment = nil
    if let formId = answer.newChatFormId {
      router.open(
        NewTaskRoute(
          environmentId: target.environmentId, projectId: target.projectId,
          worktreeId: target.worktreeId, formId: formId))
    } else {
      added = RycoToast(id: (added?.id ?? 0) + 1, message: words.added, actionTitle: words.open)
    }
  }

  private func goToChat() {
    guard let threadId = target.threadId else { return }
    added = nil
    let chat = ThreadRoute(environmentId: target.environmentId, threadId: threadId)
    router.goBack(to: chat) {
      $0.environmentId == target.environmentId && $0.threadId == threadId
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
