import RycoDesign
import RycoRuntime
import SwiftUI

/// One row under the tabs of a pull request.
struct PullRequestDetailRowView: View {
  let row: KeyedRow<PullRequestsDetailRow>
  let viewId: String
  let route: ProjectPullRequestRoute
  /// What VoiceOver says after something was copied.
  let copied: String

  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL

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
        ForEach(post.threads, id: \.id) { ReviewThread(thread: $0, viewId: viewId) }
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
    case .commit(let commit):
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(commit.title).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
        HStack(spacing: .ryco.x2) {
          Text(commit.shortId).rycoMono(.label)
          if let author = commit.author { Text(author).rycoFont(.label).lineLimit(1) }
        }
        .foregroundStyle(.ryco.foregroundMuted)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .background(.ryco.card, in: .ryco(.card))
      .contextMenu { copyButton(commit.copyLabel, commit.id) }
      .accessibilityElement(children: .combine)
    case .file(let file): fileView(file)
    case .note(let note):
      Text(note.text)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x1)
    }
  }

  private func copyButton(_ title: String, _ text: String) -> some View {
    Button(title, systemImage: "doc.on.doc") { copyPullRequestText(text, said: copied) }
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

  private func fileView(_ file: PullRequestsDetailContentFile) -> some View {
    Button {
      router.open(
        ProjectPullRequestFileRoute(
          environmentId: route.environmentId, projectId: route.projectId, number: route.number,
          path: file.path))
    } label: {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(file.name).rycoMono(.footnote).foregroundStyle(.ryco.foreground)
          if let directory = file.directory {
            Text(directory).rycoMono(.caption).foregroundStyle(.ryco.foregroundTertiary)
          }
        }
        .lineLimit(1)
        .truncationMode(.middle)
        .frame(maxWidth: .infinity, alignment: .leading)
        Text(file.changes).rycoMono(.caption).foregroundStyle(.ryco.foregroundTertiary).fixedSize()
        RycoRowChevron()
      }
    }
    .buttonStyle(.rycoCard)
    .contextMenu { copyButton(file.copyLabel, file.path) }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("pullrequest.file.\(file.path)")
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
private struct ReviewThread: View {
  let thread: PullRequestsThread
  let viewId: String

  @Environment(RycoCore.self) private var core
  /// A resolved one is folded until it is asked for; one resolved here stays as it is read.
  @State private var isUnfolded = false

  private var isFolded: Bool { thread.resolved != nil && !isUnfolded }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if thread.resolved == nil {
        head
      } else {
        Button {
          withAnimation(.snappy(duration: 0.2)) { isUnfolded.toggle() }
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
      if !isFolded { conversation }
      if thread.replyLabel != nil || thread.resolve != nil { actions }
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
      Text(thread.location).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(2)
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
          isUnfolded = !isFolded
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
