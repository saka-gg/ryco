import RycoDesign
import RycoRuntime
import SwiftUI

/// A row of the list: a section's heading, a pull request, or the branch a stack lands on.
struct PullRequestListRowView: View {
  let row: KeyedRow<PullRequestsListRow>
  let project: PullRequestsProject
  let words: PullRequestsListWords

  var body: some View {
    switch row.value.content {
    case .heading(let heading):
      HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
        Text(heading.title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
        Text(heading.count, format: .number.grouping(.never))
          .rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x1)
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
    case .pullRequest(let pullRequest):
      PullRequestRow(pullRequest: pullRequest, project: project, words: words)
    case .foot(let foot): StackFoot(foot: foot)
    }
  }
}

private enum Spine {
  /// The width of the column with the state; the line runs down its middle.
  static let column: CGFloat = 24
  static let width: CGFloat = 2

  static func color(_ tone: PullRequestsSpineTone) -> Color {
    switch tone {
    case .base: .ryco.border
    case .landable: .ryco.success.opacity(0.6)
    case .merged: .ryco.merged.opacity(0.6)
    }
  }
}

private struct PullRequestRow: View {
  let pullRequest: PullRequestsListContentPullRequest
  let project: PullRequestsProject
  let words: PullRequestsListWords

  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    Button {
      router.open(
        ProjectPullRequestRoute(
          environmentId: project.environmentId, projectId: project.projectId,
          number: pullRequest.number))
    } label: {
      HStack(alignment: .top, spacing: .ryco.x3) {
        PullRequestSymbol(glyph: pullRequest.glyph, conflict: pullRequest.conflict)
          .frame(width: Spine.column)
          .padding(.top, 14)
        VStack(alignment: .leading, spacing: .ryco.x1) {
          origin
          Text(pullRequest.title)
            .rycoFont(.body, .medium)
            .foregroundStyle(.ryco.foreground)
            .lineLimit(textSize.isAccessibilitySize ? nil : 2)
            .multilineTextAlignment(.leading)
          facts
        }
        .padding(.vertical, .ryco.x3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
      }
      .padding(.horizontal, .ryco.listInset)
      .background(alignment: .topLeading) { spine.padding(.leading, .ryco.listInset) }
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .contextMenu {
      Section(pullRequest.reference) {
        if let startChat = pullRequest.startChatLabel {
          Button(startChat, systemImage: "bubble.left.and.text.bubble.right") {
            router.open(
              NewTaskRoute(
                environmentId: project.environmentId, projectId: project.projectId,
                sourcePullRequest: pullRequest.number, sourceTitle: pullRequest.title))
          }
        }
        Button(words.openOnHost, systemImage: "safari") { openURL.web(pullRequest.url) }
        Button(words.copyLink, systemImage: "link") {
          copyPullRequestText(pullRequest.url, said: words.copied)
        }
        Button(words.copyBranch, systemImage: "arrow.triangle.branch") {
          copyPullRequestText(pullRequest.branch, said: words.copied)
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(pullRequest.accessibilityLabel)
    .accessibilityHint(words.rowHint)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("pullrequests.row.\(pullRequest.number)")
  }

  @ViewBuilder private var origin: some View {
    if textSize.isAccessibilitySize {
      RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x1) {
        author
        time
      }
    } else {
      HStack(spacing: .ryco.x1_5) {
        author
        Spacer(minLength: 0)
        time
      }
    }
  }

  @ViewBuilder private var author: some View {
    Text(pullRequest.reference).rycoMono(.label).foregroundStyle(.ryco.foregroundMuted)
      .lineLimit(1).fixedSize()
    if let author = pullRequest.author {
      Text(author).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        .lineLimit(textSize.isAccessibilitySize ? nil : 1)
    }
    if let stack = pullRequest.stack { count(stack, symbol: "square.stack.3d.up") }
  }

  @ViewBuilder private var time: some View {
    if let time = pullRequest.time {
      Text(time).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
        .lineLimit(1).fixedSize()
    }
  }

  /// On one line; at the largest text sizes they wrap instead of being cut.
  @ViewBuilder private var facts: some View {
    if textSize.isAccessibilitySize {
      RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x1) {
        readiness
        labels
        numbers
      }
    } else {
      HStack(spacing: .ryco.x2) {
        HStack(spacing: .ryco.x1_5) {
          readiness.fixedSize().layoutPriority(1)
          labels
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        numbers
      }
    }
  }

  private var readiness: some View {
    Text(pullRequest.readiness.label)
      .rycoFont(.label, .bold)
      .foregroundStyle(pullRequest.readiness.tone.color)
      .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
  }

  @ViewBuilder private var labels: some View {
    ForEach(pullRequest.labels, id: \.name) { PullRequestLabelChip(label: $0) }
    if let more = pullRequest.moreLabels {
      Text(more).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary).fixedSize()
    }
  }

  @ViewBuilder private var numbers: some View {
    if let comments = pullRequest.comments { count(comments, symbol: "bubble.left") }
    if let checks = pullRequest.checks { PullRequestCheckRing(counts: checks, size: 15) }
    if let review = pullRequest.review { PullRequestSymbol(glyph: review, size: 13) }
    if let diff = pullRequest.diff { PullRequestDiffStats(diff: diff) }
  }

  private func count(_ text: String, symbol: String) -> some View {
    HStack(spacing: .ryco.x0_5) {
      RycoSymbol(symbol, size: 11).foregroundStyle(.ryco.iconMuted)
      Text(text).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
    }
    .fixedSize()
  }

  /// The line that joins the layers of a stack, broken around the state.
  @ViewBuilder private var spine: some View {
    if let spine = pullRequest.spine {
      VStack(spacing: 0) {
        Rectangle().fill(spine.up.map(Spine.color) ?? .clear).frame(height: 12)
        Color.clear.frame(height: 26)
        Rectangle().fill(Spine.color(spine.down))
      }
      .frame(width: Spine.width)
      .frame(width: Spine.column)
    }
  }
}

/// The base a stack lands on, which closes its line.
private struct StackFoot: View {
  let foot: PullRequestsListContentFoot

  @Environment(\.rycoTypography) private var typography

  var body: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      VStack(spacing: 0) {
        Rectangle().fill(.ryco.border).frame(width: Spine.width, height: 6)
        Circle().strokeBorder(.ryco.border, lineWidth: Spine.width).frame(width: 10, height: 10)
      }
      .frame(width: Spine.column)
      text
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, .ryco.x1)
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.bottom, .ryco.x3)
    .accessibilityElement(children: .combine)
  }

  private var text: Text {
    foot.parts.reduce(
      Text(foot.base).font(typography.monoFont(.label)).foregroundStyle(.ryco.foregroundSecondary)
    ) { line, part in
      line + Text(" · \(part.text)").foregroundStyle(part.tone.color)
    }
  }
}
