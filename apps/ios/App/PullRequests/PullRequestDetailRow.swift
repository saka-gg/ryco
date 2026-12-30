import RycoDesign
import RycoRuntime
import SwiftUI

/// One row under the tabs of a pull request.
struct PullRequestDetailRowView: View {
  let row: KeyedRow<PullRequestsDetailRow>
  let viewId: String
  let route: ProjectPullRequestRoute
  let state: PullRequestsDetailTopic.State

  /// The resolved threads that were opened again.
  @State private var unfolded: Set<String> = []
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    content
      .padding(.horizontal, .ryco.listInset)
      .padding(.bottom, .ryco.x2)
  }

  @ViewBuilder private var content: some View {
    switch row.value.content {
    case .section(let section):
      HStack(alignment: .firstTextBaseline) {
        Text(section.title)
          .rycoFont(.label, .bold)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityAddTraits(.isHeader)
        if let detail = section.detail {
          Text(detail).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        }
      }
      .padding(.horizontal, .ryco.x1)
      .padding(.top, .ryco.x3)
    case .description(let description):
      PullRequestText(description.body).modifier(PostSurface())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pullrequest.description")
    case .post(let post):
      VStack(alignment: .leading, spacing: .ryco.x1_5) {
        ActorLine(actor: post.actor)
        if let body = post.body { PullRequestText(body) }
        ForEach(post.threads, id: \.id) { thread in
          ReviewThread(
            thread: thread, viewId: viewId, unfolded: $unfolded,
            open: thread.opens.map { place in { router.open(route.place(place, in: state)) } })
        }
      }
      .modifier(PostSurface())
    case .event(let event): eventView(event)
    case .check(let check):
      Button {
        if let url = check.url { openURL.web(url) }
      } label: {
        HStack(spacing: .ryco.x3) {
          PullRequestSymbol(glyph: check.state, size: 16)
          lines(check.title, detail: check.detail)
        }
      }
      .buttonStyle(.rycoCard)
      .allowsHitTesting(check.url != nil)
      .accessibilityElement(children: .combine)
      .accessibilityRemoveTraits(check.url == nil ? .isButton : [])
    case .commit(let commit): commitView(commit)
    case .file(let file): fileView(file)
    case .draft(let draft): DraftCard(draft: draft.value, viewId: viewId)
    case .note(let note):
      Text(note.text)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x1)
    }
  }

  private func copyButton(_ title: String, _ text: String) -> some View {
    Button(title, systemImage: "doc.on.doc") { copyPullRequestText(text, said: state.header?.copiedLabel ?? "") }
  }

  private func lines(_ title: String, detail: String) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(title).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground).lineLimit(2)
      Text(detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted).lineLimit(2)
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func eventView(_ event: PullRequestsDetailContentEvent) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      ActorLine(actor: event.actor)
      ForEach(event.commits, id: \.id) { commit in
        HStack(spacing: .ryco.x2) {
          if let checks = commit.checks { PullRequestSymbol(glyph: checks, size: 11) }
          Text(commit.shortId).rycoMono(.caption).foregroundStyle(.ryco.foregroundTertiary)
            .fixedSize()
          Text(commit.title).rycoFont(.label).foregroundStyle(.ryco.foreground).lineLimit(1)
        }
        .padding(.leading, .ryco.x2)
        .accessibilityElement(children: .combine)
      }
    }
    .padding(.horizontal, .ryco.x1)
    .padding(.vertical, .ryco.x1)
  }

  private func commitView(_ commit: PullRequestsDetailContentCommit) -> some View {
    Button {
      if let route = route.commit(commit.id, in: state) { router.open(route) }
    } label: {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          Text(commit.title).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
          HStack(spacing: .ryco.x2) {
            Text(commit.shortId).rycoMono(.label)
            if let author = commit.author { Text(author).rycoFont(.label).lineLimit(1) }
          }
          .foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if commit.opens { RycoRowChevron() }
      }
    }
    .buttonStyle(.rycoCard)
    .allowsHitTesting(commit.opens)
    .contextMenu { copyButton(commit.copyLabel, commit.id) }
    .accessibilityElement(children: .combine)
    .accessibilityRemoveTraits(commit.opens ? [] : .isButton)
    .accessibilityIdentifier("pullrequest.commit.\(commit.shortId)")
  }

  private func fileView(_ file: PullRequestsDetailContentFile) -> some View {
    HStack(spacing: 0) {
      Button {
        router.open(route.file(file.path, in: state))
      } label: {
        HStack(spacing: .ryco.x3) {
          if let status = file.status {
            FileStatusMark(status: status.kind.rawValue).accessibilityLabel(status.label)
          }
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(file.name).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
              .lineLimit(2)
            if let directory = file.directory {
              Text(directory).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
                .lineLimit(1).truncationMode(.head)
            }
            if let comments = file.comments {
              Text(comments).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
                .lineLimit(2)
            }
            if textSize.isAccessibilitySize { counts(file) }
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          if !textSize.isAccessibilitySize { counts(file) }
        }
        .opacity(file.viewed?.on == true ? 0.6 : 1)
        .padding(.leading, .ryco.x4)
        .padding(.trailing, file.viewed == nil ? .ryco.x4 : .ryco.x1)
        .padding(.vertical, .ryco.x2)
        .frame(minHeight: 52)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("pullrequest.file.\(file.path)")
      if let viewed = file.viewed {
        ViewedButton(viewed: viewed, path: file.path, viewId: viewId).padding(.trailing, .ryco.x1)
      }
    }
    .background(.ryco.card, in: .ryco(.card))
    .contextMenu { copyButton(file.copyLabel, file.path) }
  }

  @ViewBuilder private func counts(_ file: PullRequestsDetailContentFile) -> some View {
    if let binary = file.binaryLabel {
      Text(binary).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
    } else {
      ChangeCounts(additions: file.additions, deletions: file.deletions)
    }
  }
}

private struct PostSurface: ViewModifier {
  func body(content: Content) -> some View {
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .rycoSurface(.ryco.card, border: .ryco.border)
  }
}

/// "@octocat approved these changes · 3h".
private struct ActorLine: View {
  let actor: PullRequestsActor

  @Environment(\.rycoTypography) private var typography

  var body: some View {
    text.rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var text: Text {
    var line = Text("")
    if let author = actor.author {
      line =
        line
        + Text(author).font(typography.font(.label, .bold)).foregroundStyle(.ryco.foreground)
      if !actor.text.isEmpty { line = line + Text(" ") }
    }
    line = line + Text(actor.text).foregroundStyle(actor.tone.color)
    if let time = actor.time {
      line = line + Text(" · \(time)").foregroundStyle(.ryco.foregroundTertiary)
    }
    return line
  }
}

/// The comments on one line of the code.
struct ReviewThread: View {
  let thread: PullRequestsThread
  let viewId: String
  /// A resolved one is folded until it is asked for; one resolved here stays as it is read. Kept
  /// outside: a row that scrolls away forgets.
  @Binding var unfolded: Set<String>
  /// Shows the lines it is about; nil where they are on screen.
  var open: (() -> Void)?

  @Environment(RycoCore.self) private var core

  private var isFolded: Bool { thread.resolved != nil && !unfolded.contains(thread.id) }

  private func fold(_ isFolded: Bool) {
    if isFolded { unfolded.remove(thread.id) } else { unfolded.insert(thread.id) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if thread.resolved == nil {
        if let open, !thread.location.isEmpty {
          Button(action: open) {
            HStack(spacing: .ryco.x2) {
              head.frame(maxWidth: .infinity, alignment: .leading)
              RycoRowChevron()
            }
            .frame(minHeight: .ryco.touchTarget)
            .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .accessibilityIdentifier("pullrequest.thread.lines")
        } else {
          head
        }
      } else {
        Button {
          withAnimation(.snappy(duration: 0.2)) { fold(!isFolded) }
        } label: {
          HStack(spacing: .ryco.x2) {
            head.frame(maxWidth: .infinity, alignment: .leading)
            RycoSymbol("chevron.down", size: 11)
              .foregroundStyle(.ryco.iconSubtle)
              .rotationEffect(.degrees(isFolded ? 0 : 180))
          }
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("pullrequest.thread.fold")
      }
      if !isFolded {
        conversation
        if thread.replyLabel != nil || thread.resolve != nil { actions }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x2_5)
    .rycoSurface(.ryco.cardAlt, border: .ryco.borderSubtle, radius: .control)
    .padding(.top, .ryco.x0_5)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("pullrequest.thread")
  }

  private var head: some View {
    RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x0_5) {
      if !thread.location.isEmpty {
        Text(thread.location).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(2)
      }
      if let resolved = thread.resolved {
        Text(resolved).rycoFont(.caption, .medium).foregroundStyle(.ryco.success)
      }
      if let outdated = thread.outdated {
        Text(outdated).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
      }
    }
  }

  @ViewBuilder private var conversation: some View {
    ForEach(thread.comments, id: \.id) { comment in
      VStack(alignment: .leading, spacing: .ryco.x1) {
        ActorLine(
          actor: .init(author: comment.author, text: "", tone: .neutral, time: comment.time))
        PullRequestText(comment.body)
      }
    }
    if let more = thread.more {
      Text(more).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
    }
  }

  private var actions: some View {
    RycoFlow(spacing: .ryco.x5, lineSpacing: 0) {
      if let reply = thread.replyLabel {
        action(reply) {
          core.send(
            PullRequestsOpenSheetCommand(viewId: viewId, kind: .reply, threadId: thread.id))
        }
        .accessibilityIdentifier("pullrequest.thread.reply")
      }
      if let resolve = thread.resolve {
        action(resolve.label) {
          fold(isFolded)
          core.send(
            PullRequestsResolveThreadCommand(
              viewId: viewId, threadId: thread.id, resolved: resolve.resolves))
        }
        .disabled(!resolve.enabled)
        .sensoryFeedback(.impact, trigger: resolve.resolves)
        .accessibilityIdentifier("pullrequest.thread.resolve")
      }
    }
  }

  private func action(_ title: String, run: @escaping () -> Void) -> some View {
    Button(action: run) {
      Text(title)
        .rycoFont(.label, .bold)
        .foregroundStyle(.ryco.foreground)
        .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget, alignment: .leading)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
  }
}
