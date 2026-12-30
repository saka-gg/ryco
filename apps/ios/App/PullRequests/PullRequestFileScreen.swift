import RycoDesign
import RycoRuntime
import SwiftUI

/// One changed file of a pull request, or of one of its commits: its lines, whether the reader has
/// seen it, and the way through the others.
struct PullRequestFileScreen: View {
  let route: ProjectPullRequestFileRoute
  @State private var path: String
  @State private var viewId = UUID().uuidString.lowercased()

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage

  init(route: ProjectPullRequestFileRoute) {
    self.route = route
    _path = State(initialValue: route.path)
  }

  var body: some View {
    TopicReader(SettingsLookTopic()) { _, look in
      TopicReader(route.detail(viewId)) { detail, over in
        TopicReader(route.file(path, viewId), isSteady: true) { store, state in
          PullRequestFileView(
            state: state, diff: store.lists.diff.rows.first?.value.value,
            comments: store.lists.comments, detail: detail,
            over: over, viewId: viewId, wraps: look.wrapsCode, linksHere: state.path == route.path,
            open: { path = $0 }, leave: leave)
        }
      }
    }
    .navigationTitle((path as NSString).lastPathComponent)
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(PullRequestsSetOnScreenCommand(viewId: viewId, onScreen: isInFront))
    }
  }

  private var isInFront: Bool {
    router.top === stage && (stage.path.last ?? stage.root) == AnyRoute(route)
  }

  /// Back to the files when they are under this screen, otherwise to them in its place.
  private func leave() {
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
        environmentId: route.environmentId, projectId: route.projectId, number: route.number,
        tab: "files"))
  }
}

extension ProjectPullRequestFileRoute {
  fileprivate func detail(_ viewId: String) -> PullRequestsDetailTopic {
    PullRequestsDetailTopic(
      viewId: viewId, environmentId: environmentId, projectId: projectId, number: number,
      tab: tab, commit: commit, file: path, line: line, side: side, reviewHead: reviewHead,
      reviewBase: reviewBase, reviewTarget: reviewTarget)
  }

  fileprivate func file(_ shown: String, _ viewId: String) -> PullRequestsFileTopic {
    PullRequestsFileTopic(
      viewId: viewId, environmentId: environmentId, projectId: projectId, number: number,
      tab: tab, commit: commit, file: path, line: line, side: side, reviewHead: reviewHead,
      reviewBase: reviewBase, reviewTarget: reviewTarget, path: shown)
  }
}

private struct PullRequestFileView: View {
  let state: PullRequestsFileTopic.State
  let diff: PullRequestsDiff?
  let comments: KeyedList<PullRequestsFileComment>
  let detail: TopicStore<PullRequestsDetailTopic>
  let over: PullRequestsDetailTopic.State
  let viewId: String
  let wraps: Bool
  /// The file the link was about.
  let linksHere: Bool
  let open: (String) -> Void
  let leave: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(\.openURL) private var openURL
  /// How often the reader asked for the next comment.
  @State private var jumps = 0
  @State private var unfolded: Set<String> = []

  private var labels: DiffLabels { DiffLabels(state.labels) }
  private var neighbours: DiffNeighbours {
    DiffNeighbours(previous: state.previousFile != nil, next: state.nextFile != nil)
  }

  var body: some View {
    content
      .navigationTitle(state.name)
      .toolbar {
        if let review = state.reviewLabel {
          ToolbarItem(placement: .primaryAction) {
            Button {
              core.send(
                PullRequestsOpenSheetCommand(viewId: viewId, kind: .review, threadId: nil))
            } label: {
              RycoBarLabel(review).fontWeight(.semibold)
            }
            .accessibilityIdentifier("pullrequest.file.review")
          }
        }
        ToolbarItem(placement: .primaryAction) { menu }
      }
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("pullrequest.file")
      .pullRequestForms(detail, viewId: viewId)
  }

  @ViewBuilder private var content: some View {
    if let blocked = state.blocked {
      BlockedPullRequest(blocked: blocked, viewId: viewId)
    } else {
      VStack(spacing: 0) {
        notice
        header
        Divider().overlay(Color.ryco.border)
        lines.frame(maxWidth: .infinity, maxHeight: .infinity)
        if over.sheet == nil, let message = over.message {
          PassingMessage(message: message, viewId: viewId)
        }
        Divider().overlay(Color.ryco.border)
        DiffTurns(labels: labels, neighbours: neighbours, turn: turn) { advance }
      }
    }
  }

  @ViewBuilder private var notice: some View {
    if let notice = over.notice {
      PullRequestNoticeRow(text: notice.text, action: notice.action?.label) {
        core.send(PullRequestsAnswerNoticeCommand(viewId: viewId))
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x2)
    }
  }

  private var header: some View {
    DiffHeader(
      path: state.path, detail: state.detail, additions: state.additions,
      deletions: state.deletions
    ) {
      HStack(spacing: 0) {
        if let comments = state.comments { nextComment(comments) }
        if let viewed = state.viewed {
          ViewedButton(
            viewed: viewed, path: state.path, viewId: viewId, showsLabel: state.comments == nil)
        }
      }
    }
  }

  private func nextComment(_ comments: PullRequestsCommentCount) -> some View {
    Button {
      jumps += 1
    } label: {
      HStack(spacing: .ryco.x1) {
        RycoSymbol("text.bubble", size: 15)
        Text(comments.count, format: .number).rycoFont(.label, .medium).monospacedDigit()
      }
      .foregroundStyle(.ryco.foregroundSecondary)
      .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(comments.label)
    .accessibilityIdentifier("pullrequest.file.comments")
  }

  private var menu: some View {
    DiffMenu(
      labels: labels, path: state.path, wraps: wraps, patch: state.canShare ? { await patch() } : nil,
      more: more, act: { _ in copyWebLink(nil) })
  }

  private var more: [RycoMenuAction] {
    guard let title = state.webLinkLabel else { return [] }
    return [RycoMenuAction(id: "web", title: title, systemImage: "link")]
  }

  @ViewBuilder private var lines: some View {
    if let message = state.message {
      ScrollView {
        VStack(spacing: .ryco.x2) {
          RycoEmptyState(
            message.title, detail: message.detail, variant: .plain, actionTitle: message.retryLabel
          ) { core.send(PullRequestsRefreshCommand(viewId: viewId)) }
          if let link = message.open {
            Button(link.label) { openURL.web(link.url) }.buttonStyle(.rycoQuiet)
          }
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x10)
      }
      .turnsDiff(turn)
      .accessibilityIdentifier("diff.message")
    } else if let diff {
      DiffView(
        diff: DiffContent(diff), wraps: wraps, labels: labels, neighbours: neighbours, turn: turn,
        expand: { _ in },
        linked: state.linked.map(DiffAnchor.init), cards: cards, card: card, jumps: jumps,
        commenting: commenting
      )
      // A file opens at its top.
      .id(state.path)
    } else {
      ProgressView().tint(.ryco.spinner)
    }
  }

  private var cards: [DiffCard] {
    comments.rows.map { row in
      let comment = row.value
      let place: DiffCard.Place =
        switch comment.place {
        case .top: .top
        case .line: comment.anchor.map { .under(DiffAnchor($0)) } ?? .end
        case .end: .end
        }
      return DiffCard(id: comment.id, place: place)
    }
  }

  private func card(_ id: String) -> AnyView {
    guard let row = comments.rows.first(where: { $0.value.id == id }) else {
      return AnyView(EmptyView())
    }
    return AnyView(FileCommentCard(row: row, viewId: viewId, unfolded: $unfolded))
  }

  private var commenting: DiffCommenting? {
    guard let words = state.commenting else { return nil }
    return DiffCommenting(
      title: { words.title($0, $1) }, comment: words.comment, clear: words.clear, hint: words.hint
    ) { from, to in
      core.send(
        PullRequestsCommentOnLinesCommand(
          viewId: viewId, path: state.path, from: PullRequestsAnchor(from),
          to: PullRequestsAnchor(to)))
    }
  }

  /// Marks this file viewed and goes on with the next one that is not.
  @ViewBuilder private var advance: some View {
    if let advance = state.advance {
      Button {
        if advance.marks {
          core.send(
            PullRequestsSetViewedCommand(viewId: viewId, path: state.path, viewed: true))
        }
        if let next = advance.path { open(next) } else { leave() }
      } label: {
        Text(advance.label).lineLimit(1).minimumScaleFactor(0.6)
      }
      .buttonStyle(.rycoPrimary(.compact))
      .sensoryFeedback(.impact(weight: .light), trigger: state.path)
      .accessibilityIdentifier("pullrequest.file.advance")
    }
  }

  private func turn(_ direction: DiffDirection) {
    if let to = direction == .next ? state.nextFile : state.previousFile { open(to) }
  }

  private func patch() async -> (name: String, text: String)? {
    await core.attempt(PullRequestsPatchCommand(viewId: viewId, path: state.path))
      .map { ($0.fileName, $0.text) }
  }

  private func copyWebLink(_ anchor: DiffAnchor?) {
    let command = PullRequestsWebLinkCommand(
      viewId: viewId, path: state.path, line: anchor?.line ?? state.linked?.line,
      side: anchor.map { $0.side == .left ? .left : .right } ?? state.linked?.side)
    Task {
      guard let link = await core.attempt(command)?.url else { return }
      copyPullRequestText(link, said: over.header?.copiedLabel ?? "")
    }
  }
}

extension DiffAnchor {
  fileprivate init(_ anchor: PullRequestsAnchor) {
    self.init(line: anchor.line, side: anchor.side == .left ? .left : .right)
  }
}

extension PullRequestsAnchor {
  fileprivate init(_ anchor: DiffAnchor) {
    self.init(line: anchor.line, side: anchor.side == .left ? .left : .right)
  }
}

extension PullRequestsCommenting {
  /// The core's words with the picked lines in them, which it does not hear of before a comment.
  fileprivate func title(_ from: DiffAnchor, _ to: DiffAnchor) -> String {
    func one(_ anchor: DiffAnchor) -> String {
      (anchor.side == .left ? oldLine : line)
        .replacingOccurrences(of: "{line}", with: String(anchor.line))
    }
    if from == to { return one(to) }
    if from.side != to.side { return "\(one(from)) – \(one(to))" }
    return (from.side == .left ? oldLines : lines)
      .replacingOccurrences(of: "{from}", with: String(from.line))
      .replacingOccurrences(of: "{to}", with: String(to.line))
  }
}

/// How the last change ended, under the lines and not over them. What went well goes by itself.
private struct PassingMessage: View {
  let message: PullRequestsMessage
  let viewId: String

  @State private var hasPassed = false

  var body: some View {
    Group {
      if !hasPassed {
        PullRequestActionBar(bar: nil, message: message, viewId: viewId)
          .padding(.bottom, .ryco.x2)
      }
    }
    .task(id: message.text) {
      hasPassed = false
      guard message.tone == .success, (try? await Task.sleep(for: .seconds(3))) != nil else {
        return
      }
      withAnimation(.snappy(duration: 0.2)) { hasPassed = true }
    }
  }
}

/// What was said about a line, or what the reader is about to say.
private struct FileCommentCard: View {
  let row: KeyedRow<PullRequestsFileComment>
  let viewId: String
  @Binding var unfolded: Set<String>

  var body: some View {
    Group {
      switch row.value.content {
      case .thread(let thread):
        ReviewThread(thread: thread.value, viewId: viewId, unfolded: $unfolded)
      case .draft(let draft): DraftCard(draft: draft.value, viewId: viewId)
      }
    }
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x1_5)
  }
}

/// A comment on lines that is not sent yet; a tap opens it.
struct DraftCard: View {
  let draft: PullRequestsDraft
  let viewId: String

  @Environment(RycoCore.self) private var core

  var body: some View {
    Button {
      core.send(PullRequestsEditCommentCommand(viewId: viewId, commentId: draft.commentId))
    } label: {
      HStack(spacing: .ryco.x2) {
        DraftText(draft: draft)
        if draft.editLabel != nil { RycoRowChevron() }
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2_5)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
      .rycoSurface(.ryco.card, border: .ryco.border, radius: .control)
    }
    .buttonStyle(.rycoPress)
    .disabled(draft.editLabel == nil)
    .accessibilityElement(children: .combine)
    .accessibilityHint(draft.editLabel ?? "")
    .accessibilityIdentifier("pullrequest.draft")
  }
}

private struct DraftText: View {
  let draft: PullRequestsDraft

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x0_5) {
        HStack(spacing: .ryco.x1) {
          RycoSymbol("square.and.pencil", size: 12)
          Text(draft.label).rycoFont(.caption, .medium)
        }
        .foregroundStyle(.ryco.foregroundSecondary)
        if !draft.detail.isEmpty {
          Text(draft.detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      Text(draft.body).rycoFont(.footnote).foregroundStyle(.ryco.foreground)
        .multilineTextAlignment(.leading)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// The box that says the reader is through with a file.
struct ViewedButton: View {
  let viewed: PullRequestsViewed
  let path: String
  let viewId: String
  var showsLabel = false

  @Environment(RycoCore.self) private var core

  var body: some View {
    Button {
      core.send(PullRequestsSetViewedCommand(viewId: viewId, path: path, viewed: !viewed.on))
    } label: {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(viewed.on ? "checkmark.circle.fill" : "circle", size: 19)
          .foregroundStyle(viewed.on ? .ryco.success : .ryco.iconMuted)
        if showsLabel {
          Text(viewed.label)
            .rycoFont(.label, .medium)
            .foregroundStyle(viewed.on ? .ryco.success : .ryco.foregroundMuted)
            .lineLimit(1)
        }
      }
      .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .disabled(!viewed.enabled)
    .sensoryFeedback(.selection, trigger: viewed.on)
    .accessibilityLabel(
      showsLabel ? viewed.label : "\(viewed.label), \((path as NSString).lastPathComponent)"
    )
    .accessibilityAddTraits(viewed.on ? [.isToggle, .isSelected] : .isToggle)
    .accessibilityIdentifier("pullrequest.viewed.\(path)")
  }
}
