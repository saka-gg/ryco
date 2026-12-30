import RycoDesign
import RycoRuntime
import SwiftUI

/// One pull request: what it is, what it waits for, its conversation, commits, checks and files,
/// and what the reader may do with it.
struct PullRequestScreen: View {
  let route: ProjectPullRequestRoute

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var viewId = UUID().uuidString.lowercased()

  var body: some View {
    TopicReader(
      PullRequestsDetailTopic(
        viewId: viewId, environmentId: route.environmentId, projectId: route.projectId,
        number: route.number, tab: route.tab, commit: route.commit, file: nil,
        line: route.line, side: route.side, reviewHead: route.reviewHead, reviewBase: route.reviewBase,
        reviewTarget: route.reviewTarget)
    ) { store, state in
      PullRequestDetail(store: store, state: state, viewId: viewId, route: route)
    }
    .navigationTitle("#\(route.number)")
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(PullRequestsSetOnScreenCommand(viewId: viewId, onScreen: isInFront))
    }
  }

  private var isInFront: Bool {
    router.top === stage && (stage.path.last ?? stage.root) == AnyRoute(route)
  }
}

private struct PullRequestDetail: View {
  let store: TopicStore<PullRequestsDetailTopic>
  let state: PullRequestsDetailTopic.State
  let viewId: String
  let route: ProjectPullRequestRoute

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var capture: TaskCapture?

  var body: some View {
    Group {
      if let blocked = state.blocked {
        BlockedPullRequest(blocked: blocked, viewId: viewId)
      } else {
        content
          .safeAreaInset(edge: .bottom, spacing: 0) {
            PassingMessage(message: shownMessage) {
              PullRequestActionBar(bar: state.bar, message: $0, viewId: viewId)
            }
          }
      }
    }
    .navigationTitle(state.title)
    .toolbar {
      if state.blocked == nil, let header = state.header {
        PullRequestMenu(header: header, viewId: viewId) {
          guard let number = Int(route.number) else { return }
          capture = TaskCapture(
            on: stage,
            from: TasksCaptureOrigin(
              environmentId: route.environmentId, projectId: route.projectId,
              link: .pullRequest(
                .init(number: number, title: header.title, url: header.url))))
        }
      }
    }
    .taskCapture($capture)
    .pullRequestForms(store, viewId: viewId)
  }

  /// The form says it itself.
  private var shownMessage: PullRequestsMessage? { state.sheet == nil ? state.message : nil }

  private var content: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let commit = state.commit { commitHead(commit) } else { pullRequestHead }
        VStack(alignment: .leading, spacing: .ryco.x3) {
          if let prompt = state.commentPrompt { commentButton(prompt) }
          if let progress = state.progress {
            FilesProgress(progress: progress) { router.open(route.file($0, in: state)) }
          }
          if let note = state.filesNote { PullRequestNoticeRow(text: note, symbol: "eye.slash") }
          if let copy = state.offline { OfflineChanges(copy: copy, viewId: viewId) }
          if state.tab == .checks, let rerun = state.rerun {
            PullRequestRerunButton(rerun: rerun, viewId: viewId)
          }
          if state.loading { RycoLoadingStrip() }
        }
        .padding(.horizontal, .ryco.listInset)
        .padding(.bottom, .ryco.x2)
        ForEach(store.lists.rows.rows) {
          PullRequestDetailRowView(
            row: $0, viewId: viewId, route: route, state: state)
        }
      }
      .padding(.bottom, .ryco.x6)
    }
    .refreshable { await core.attempt(PullRequestsRefreshCommand(viewId: viewId)) }
    .accessibilityIdentifier("pullrequest.detail")
  }

  @ViewBuilder private var pullRequestHead: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      notice
      if let header = state.header {
        PullRequestHeaderView(header: header, viewId: viewId, route: route)
      }
      if let error = state.loadError { RycoErrorBanner(error) }
      if let checks = state.checks {
        ChecksCard(
          checks: checks, rerun: state.tab == .checks ? nil : state.rerun, viewId: viewId)
      }
      if let people = state.people { PeopleCard(people: people, viewId: viewId) }
      if !state.chats.isEmpty { LinkedChats(title: state.chatsTitle, chats: state.chats) }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x2)
    if let stack = state.stack {
      StackCard(stack: stack, route: route).padding(.top, .ryco.x4)
    }
    tabs.padding(.vertical, .ryco.x3)
  }

  /// One commit is only its files: the rest is the pull request's.
  private func commitHead(_ commit: PullRequestsCommitHeader) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      notice
      Text(commit.title).rycoFont(.headline, .bold).foregroundStyle(.ryco.foreground)
      Text(commit.detail).rycoMono(.label).foregroundStyle(.ryco.foregroundMuted)
      Button(commit.allLabel) { core.send(PullRequestsOpenCurrentCommand(viewId: viewId)) }
        .buttonStyle(.rycoQuiet)
        .accessibilityIdentifier("pullrequest.commit.all")
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x3)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("pullrequest.commit")
  }

  @ViewBuilder private var notice: some View {
    if let notice = state.notice {
      PullRequestNoticeRow(text: notice.text, action: notice.action?.label) {
        core.send(PullRequestsAnswerNoticeCommand(viewId: viewId))
      }
    }
  }

  private var tabs: some View {
    RycoChipBar(
      state.tabs.map { RycoChoice($0.label, value: $0.tab, count: $0.count) },
      selection: Binding {
        state.tab
      } set: {
        core.send(PullRequestsSelectTabCommand(viewId: viewId, tab: $0))
      }
    )
    .sensoryFeedback(.selection, trigger: state.tab)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("pullrequest.tabs")
  }

  private func commentButton(_ prompt: String) -> some View {
    Button {
      core.send(PullRequestsOpenSheetCommand(viewId: viewId, kind: .comment, threadId: nil))
    } label: {
      HStack(spacing: .ryco.x2_5) {
        RycoSymbol("bubble.left", size: 15).foregroundStyle(.ryco.iconMuted)
        Text(prompt).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .buttonStyle(.rycoCard)
    .accessibilityIdentifier("pullrequest.comment")
  }
}

/// How many files the reader has seen, and the next one.
private struct FilesProgress: View {
  let progress: PullRequestsProgress
  let open: (String) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2_5) {
      Text(progress.label).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foregroundSecondary)
        .accessibilityIdentifier("pullrequest.progress")
      ProgressView(value: Double(progress.viewed), total: Double(max(1, progress.total)))
        .tint(.ryco.success)
        .accessibilityHidden(true)
      if let label = progress.openLabel, let path = progress.path {
        Button {
          open(path)
        } label: {
          Text(label).lineLimit(2).multilineTextAlignment(.center).frame(maxWidth: .infinity)
        }
        .buttonStyle(.rycoPrimary(.compact))
        .accessibilityIdentifier("pullrequest.files.review")
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border)
  }
}

/// The copy of the changes on this phone, or the offer to keep one.
private struct OfflineChanges: View {
  let copy: PullRequestsOfflineCopy
  let viewId: String

  @Environment(RycoCore.self) private var core

  var body: some View {
    PullRequestNoticeRow(
      text: copy.text, symbol: copy.saved ? "checkmark.circle" : "arrow.down.circle",
      action: copy.action?.label,
      identifier: copy.saved ? "pullrequest.offline.saved" : "pullrequest.offline"
    ) {
      guard let action = copy.action else { return }
      core.send(PullRequestsKeepPatchCommand(viewId: viewId, keep: action.keeps))
    }
    .disabled(copy.action?.enabled == false)
    .sensoryFeedback(.success, trigger: copy.saved) { _, saved in saved }
  }
}

/// In place of everything: the checkout is not known, or a link's revision is not the current one.
struct BlockedPullRequest: View {
  let blocked: PullRequestsBlocked
  let viewId: String

  @Environment(RycoCore.self) private var core

  var body: some View {
    ScrollView {
      VStack(spacing: .ryco.x3) {
        if blocked.busy { ProgressView().tint(.ryco.spinner) }
        RycoEmptyState(
          blocked.title, detail: blocked.detail, variant: .plain,
          actionTitle: blocked.openCurrentLabel
        ) { core.send(PullRequestsOpenCurrentCommand(viewId: viewId)) }
        if let retry = blocked.retryLabel {
          Button(retry) { core.send(PullRequestsAnswerNoticeCommand(viewId: viewId)) }
            .buttonStyle(.rycoQuiet)
        }
      }
      .padding(.horizontal, .ryco.x5)
      .padding(.vertical, 64)
      .frame(maxWidth: .infinity)
    }
    .accessibilityIdentifier("pullrequest.blocked")
  }
}

extension View {
  /// The form and the question over a pull request's screen, or over one of its files'.
  func pullRequestForms(_ store: TopicStore<PullRequestsDetailTopic>, viewId: String) -> some View {
    modifier(PullRequestForms(store: store, viewId: viewId))
  }

  /// Asks before something goes out. Only its buttons answer it.
  func pullRequestQuestion(_ question: PullRequestsConfirmation?, viewId: String) -> some View {
    modifier(PullRequestQuestion(question: question, viewId: viewId))
  }
}

private struct PullRequestForms: ViewModifier {
  let store: TopicStore<PullRequestsDetailTopic>
  let viewId: String

  @Environment(RycoCore.self) private var core

  func body(content: Content) -> some View {
    let state = store.state
    content
      .sheet(
        isPresented: Binding {
          state?.sheet != nil
        } set: {
          if !$0 { core.send(PullRequestsCloseSheetCommand(viewId: viewId)) }
        }
      ) { PullRequestSheet(store: store, viewId: viewId) }
      // Over the form it is the form's.
      .pullRequestQuestion(state?.sheet == nil ? state?.confirmation : nil, viewId: viewId)
  }
}

private struct PullRequestQuestion: ViewModifier {
  let question: PullRequestsConfirmation?
  let viewId: String

  @Environment(RycoCore.self) private var core
  /// The question goes at the tap, not when the core has heard of it.
  @State private var answered: Int?

  func body(content: Content) -> some View {
    content.rycoAlert(
      question?.title ?? "",
      isPresented: Binding {
        question != nil && question?.id != answered
      } set: {
        if !$0 { answered = question?.id }
      },
      presenting: question
    ) { question in
      Button(question.cancel, role: .cancel) {
        core.send(PullRequestsCancelQuestionCommand(viewId: viewId))
      }
      Button(question.confirm, role: question.destructive ? .destructive : nil) {
        core.send(PullRequestsConfirmCommand(viewId: viewId, id: question.id))
      }
    } message: { question in
      if let message = question.message { Text(message) }
    }
  }
}
