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
        number: route.number, tab: route.tab, commit: route.commit, line: route.line,
        side: route.side, reviewHead: route.reviewHead, reviewBase: route.reviewBase,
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
  @Environment(Stage.self) private var stage
  @State private var capture: TaskCapture?

  var body: some View {
    Group {
      if let blocked = state.blocked {
        BlockedPullRequest(blocked: blocked, viewId: viewId)
      } else {
        content
          .safeAreaInset(edge: .bottom, spacing: 0) {
            PullRequestActionBar(bar: state.bar, message: shownMessage, viewId: viewId)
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
    .sheet(
      isPresented: Binding {
        state.sheet != nil
      } set: {
        if !$0 { core.send(PullRequestsCloseSheetCommand(viewId: viewId)) }
      }
    ) { PullRequestSheet(store: store, viewId: viewId) }
    // Over the form it is the form's.
    .pullRequestQuestion(state.sheet == nil ? state.confirmation : nil, viewId: viewId)
  }

  /// The form says it itself.
  private var shownMessage: PullRequestsMessage? { state.sheet == nil ? state.message : nil }

  private var content: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: .ryco.x3) {
          if let notice = state.notice {
            PullRequestNoticeRow(text: notice.text, action: notice.action?.label) {
              core.send(PullRequestsAnswerNoticeCommand(viewId: viewId))
            }
          }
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
        VStack(alignment: .leading, spacing: .ryco.x3) {
          if let prompt = state.commentPrompt { commentButton(prompt) }
          if let note = state.filesNote { PullRequestNoticeRow(text: note, symbol: "doc.text") }
          if state.tab == .checks, let rerun = state.rerun {
            PullRequestRerunButton(rerun: rerun, viewId: viewId)
          }
          if state.loading { RycoLoadingStrip() }
        }
        .padding(.horizontal, .ryco.listInset)
        .padding(.bottom, .ryco.x2)
        ForEach(store.lists.rows.rows) {
          PullRequestDetailRowView(
            row: $0, viewId: viewId, route: route, copied: state.header?.copiedLabel ?? "")
        }
      }
      .padding(.bottom, .ryco.x6)
    }
    .refreshable { await core.attempt(PullRequestsRefreshCommand(viewId: viewId)) }
    .accessibilityIdentifier("pullrequest.detail")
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

/// In place of everything: the checkout is not known, or a link's revision is not the current one.
private struct BlockedPullRequest: View {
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
  /// Asks before something goes out. Only its buttons answer it.
  func pullRequestQuestion(_ question: PullRequestsConfirmation?, viewId: String) -> some View {
    modifier(PullRequestQuestion(question: question, viewId: viewId))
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

/// A link to one file of a pull request: its changes cannot be read here yet.
struct PullRequestFileScreen: View {
  let route: ProjectPullRequestFileRoute

  @Environment(Stage.self) private var stage

  var body: some View {
    TopicReader(PullRequestsFileTopic(number: route.number, path: route.path)) { _, state in
      ScrollView {
        RycoEmptyState(
          state.heading, detail: state.detail, variant: .plain, actionTitle: state.openLabel,
          action: openPullRequest
        )
        .padding(.horizontal, .ryco.x5)
        .padding(.vertical, 64)
      }
      .navigationTitle(state.title)
      .accessibilityIdentifier("pullrequest.file")
    }
  }

  /// Back to it when it is under this screen, otherwise in this one's place.
  private func openPullRequest() {
    guard let last = stage.path.indices.last else { return }
    let below = last > 0 ? stage.path[last - 1].route as? ProjectPullRequestRoute : nil
    if let below, below.environmentId == route.environmentId,
      below.projectId == route.projectId, below.number == route.number
    {
      stage.path.removeLast()
      return
    }
    stage.path[last] = AnyRoute(
      ProjectPullRequestRoute(
        environmentId: route.environmentId, projectId: route.projectId, number: route.number))
  }
}
