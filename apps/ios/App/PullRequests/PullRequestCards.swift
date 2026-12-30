import RycoDesign
import RycoRuntime
import SwiftUI

// What stands above the tabs of a pull request.

struct PullRequestHeaderView: View {
  let header: PullRequestsHeader
  let viewId: String
  let route: ProjectPullRequestRoute

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x1) {
        state
        if let repository = header.repository {
          Text(repository).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
        }
        Text(header.reference).rycoMono(.label).foregroundStyle(.ryco.foregroundTertiary)
      }
      HStack(alignment: .top, spacing: .ryco.x2) {
        Text(header.title)
          .rycoFont(size: 22, lineHeight: 28, .bold)
          .foregroundStyle(.ryco.foreground)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityAddTraits(.isHeader)
          .accessibilityIdentifier("pullrequest.title")
        if let edit = header.editLabel {
          Button {
            open(.edit)
          } label: {
            RycoSymbol("pencil", size: 14)
              .foregroundStyle(.ryco.icon)
              .frame(width: 32, height: 32)
              .background(.ryco.subtle, in: .circle)
              .contentShape(Rectangle().inset(by: -6))
          }
          .buttonStyle(.rycoPress)
          .accessibilityLabel(edit)
          .accessibilityIdentifier("pullrequest.edit")
        }
      }
      branches
      RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x1) {
        if let diff = header.diff { PullRequestDiffStats(diff: diff, style: .label) }
        if let files = header.files {
          Text(files).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        }
      }
      RycoFlow(spacing: .ryco.x4, lineSpacing: 0) {
        if let author = header.author {
          Text(author).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
        if let url = header.url { link(header.openLabel) { openURL.web(url) } }
      }
      if let startChat = header.startChatLabel {
        Button {
          router.open(
            NewTaskRoute(
              environmentId: route.environmentId, projectId: route.projectId,
              sourcePullRequest: route.number, sourceTitle: header.title))
        } label: {
          Label(startChat, systemImage: "bubble.left.and.text.bubble.right")
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.rycoPrimary(.compact))
        .accessibilityIdentifier("pullrequest.start-chat")
      }
      if let next = header.nextStep { nextStep(next).padding(.top, .ryco.x1) }
    }
  }

  /// On one line where both names fit, otherwise below each other and as long as they are.
  private var branches: some View {
    ViewThatFits(in: .horizontal) {
      Text(header.branches).lineLimit(1).fixedSize()
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(header.headBranch)
        Text("→ \(header.baseBranch)").foregroundStyle(.ryco.foregroundTertiary)
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .rycoMono(.label)
    .foregroundStyle(.ryco.foregroundMuted)
    .contentShape(.rect)
    .contextMenu {
      Button(header.copyBranchLabel, systemImage: "doc.on.doc") {
        copyPullRequestText(header.headBranch, said: header.copiedLabel)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(header.branches)
    .accessibilityAction(named: header.copyBranchLabel) {
      copyPullRequestText(header.headBranch, said: header.copiedLabel)
    }
    .accessibilityIdentifier("pullrequest.branches")
  }

  private var state: some View {
    HStack(spacing: .ryco.x1) {
      RycoSymbol(header.glyph.symbol, size: 12)
      Text(header.glyph.label).rycoFont(.caption, .bold)
    }
    .foregroundStyle(header.glyph.tone.color)
    .padding(.horizontal, .ryco.x2_5)
    .padding(.vertical, .ryco.x1)
    .background(header.glyph.tone.color.opacity(0.13), in: .capsule)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("pullrequest.state")
  }

  private func link(_ title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .rycoFont(.label, .bold)
        .foregroundStyle(.ryco.foreground)
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
  }

  private func nextStep(_ next: PullRequestsNextStep) -> some View {
    let border: Color =
      switch next.tone {
      case .success: .ryco.successBorder
      case .warning: .ryco.warningBorder
      case .danger: .ryco.dangerBorder
      case .neutral, .progress, .merged: .ryco.border
      }
    return VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(next.label).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
      if let reason = next.reason {
        Text(reason).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: border)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("pullrequest.next")
  }

  private func open(_ kind: PullRequestsSheetKind) {
    core.send(PullRequestsOpenSheetCommand(viewId: viewId, kind: kind, threadId: nil))
  }
}

/// Everything to take from a pull request, in reach however far it is scrolled.
struct PullRequestMenu: ToolbarContent {
  let header: PullRequestsHeader
  let viewId: String
  let onAddTask: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(\.openURL) private var openURL

  var body: some ToolbarContent {
    ToolbarItem(placement: .topBarTrailing) {
      Menu {
        if let url = header.url {
          Button(header.openLabel, systemImage: "safari") { openURL.web(url) }
          if let link = URL(string: url) { ShareLink(item: link) }
          Button(header.copyLinkLabel, systemImage: "link") { copy(url) }
        }
        Button(header.copyBranchLabel, systemImage: "arrow.triangle.branch") {
          copy(header.headBranch)
        }
        if let webLink = header.copyWebLink {
          Button(webLink.label, systemImage: "globe", action: copyWebLink)
            .accessibilityLabel(webLink.accessibilityLabel)
        }
        Button(header.addTaskLabel, systemImage: "checklist", action: onAddTask)
          .accessibilityIdentifier("pullrequest.add-task")
      } label: {
        RycoSymbol("ellipsis", size: 17, weight: .medium)
          .frame(width: 36, height: 36)
          .contentShape(.circle)
      }
      .tint(.ryco.foreground)
      .accessibilityLabel(header.menuLabel)
      .accessibilityIdentifier("pullrequest.menu")
    }
  }

  private func copy(_ text: String) { copyPullRequestText(text, said: header.copiedLabel) }

  private func copyWebLink() {
    Task {
      let answer = await core.attempt(PullRequestsWebLinkCommand(viewId: viewId, path: nil, line: nil, side: nil))
      if let url = answer?.url { copy(url) }
    }
  }
}

/// The checks at a glance with the ones that failed, and the way to all of them.
struct ChecksCard: View {
  let checks: PullRequestsChecksSummary
  /// Runs the failed ones again; nil where the Checks tab offers it.
  let rerun: PullRequestsRerun?
  let viewId: String

  @Environment(RycoCore.self) private var core
  @Environment(\.openURL) private var openURL

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      summary
      ForEach(checks.failing, id: \.id) { check in
        Rectangle().fill(.ryco.borderSubtle).frame(height: 1).padding(.leading, .ryco.x4)
        failed(check)
      }
      if let rerun {
        PullRequestRerunButton(rerun: rerun, viewId: viewId)
          .padding(.horizontal, .ryco.x3_5)
          .padding(.top, checks.failing.isEmpty ? 0 : .ryco.x1)
          .padding(.bottom, .ryco.x3)
      }
    }
    .background(.ryco.card, in: .ryco(.card))
  }

  private func failed(_ check: PullRequestsFailingCheck) -> some View {
    Button {
      if let url = check.url { openURL.web(url) }
    } label: {
      HStack(spacing: .ryco.x3) {
        PullRequestSymbol(glyph: check.state, size: 16).frame(width: 26)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(check.title).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
            .lineLimit(3)
          Text(check.detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(2)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if check.url != nil {
          RycoSymbol("arrow.up.right", size: 12).foregroundStyle(.ryco.iconSubtle)
        }
      }
    }
    .buttonStyle(.rycoCard)
    .allowsHitTesting(check.url != nil)
    .accessibilityElement(children: .combine)
    .accessibilityRemoveTraits(check.url == nil ? .isButton : [])
    .accessibilityIdentifier("pullrequest.checks.failed")
  }

  private var summary: some View {
    Button {
      core.send(PullRequestsSelectTabCommand(viewId: viewId, tab: .checks))
    } label: {
      HStack(spacing: .ryco.x3) {
        PullRequestCheckRing(counts: checks.counts, size: 26, lineWidth: 3.5)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(checks.title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
          Text(checks.summary).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            .multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        RycoRowChevron()
      }
    }
    .buttonStyle(.rycoCard)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(checks.accessibilityLabel)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("pullrequest.checks")
  }
}

/// Runs the checks that failed again. The core's label says when it is on its way.
struct PullRequestRerunButton: View {
  let rerun: PullRequestsRerun
  let viewId: String

  @Environment(RycoCore.self) private var core
  @State private var taps = 0

  var body: some View {
    Button {
      taps += 1
      core.send(PullRequestsRerunFailedChecksCommand(viewId: viewId))
    } label: {
      Label(rerun.label, systemImage: "arrow.clockwise")
        .rycoFont(.footnote, .bold)
        .foregroundStyle(.ryco.foreground)
        .padding(.horizontal, .ryco.x4)
        .frame(minHeight: .ryco.touchTarget)
        .rycoSurface(.ryco.card, border: .ryco.border, in: .capsule)
    }
    .buttonStyle(.rycoPress)
    .disabled(!rerun.enabled)
    .opacity(rerun.enabled ? 1 : 0.4)
    .sensoryFeedback(.impact, trigger: taps)
    .accessibilityIdentifier("pullrequest.rerun")
  }
}

/// Reviewers and labels, each with its picker where the reader may change them.
struct PeopleCard: View {
  let people: PullRequestsPeople
  let viewId: String

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(spacing: 0) {
      row(people.reviewersTitle, kind: .reviewers, edit: people.editReviewers) {
        if people.reviewers.isEmpty { none(people.noReviewers) }
        ForEach(people.reviewers, id: \.login) { reviewer in
          HStack(spacing: .ryco.x1) {
            RycoSymbol(reviewer.state.symbol, size: 11)
              .foregroundStyle(reviewer.state.tone.symbolColor)
            Text(reviewer.login).rycoFont(.label).foregroundStyle(.ryco.foregroundSecondary)
              .lineLimit(1)
              .minimumScaleFactor(0.6)
          }
          .padding(.horizontal, .ryco.x2)
          .padding(.vertical, .ryco.x1)
          .background(.ryco.subtle, in: .capsule)
          .accessibilityElement()
          .accessibilityLabel("\(reviewer.login), \(reviewer.state.label)")
        }
      }
      Rectangle().fill(.ryco.borderSubtle).frame(height: 1).padding(.leading, .ryco.x4)
      row(people.labelsTitle, kind: .labels, edit: people.editLabels) {
        if people.labels.isEmpty { none(people.noLabels) }
        ForEach(people.labels, id: \.name) { PullRequestLabelChip(label: $0) }
      }
    }
    .background(.ryco.card, in: .ryco(.card))
    .clipShape(.ryco(.card))
  }

  private func none(_ text: String) -> some View {
    Text(text).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
  }

  private func row(
    _ title: String, kind: PullRequestsSheetKind, edit: String?,
    @ViewBuilder values: () -> some View
  ) -> some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x2))
      : AnyLayout(HStackLayout(spacing: .ryco.x3))
    return Button {
      core.send(PullRequestsOpenSheetCommand(viewId: viewId, kind: kind, threadId: nil))
    } label: {
      HStack(spacing: .ryco.x3) {
        layout {
          Text(title)
            .rycoFont(.label, .bold)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(minWidth: 80, alignment: .leading)
          RycoFlow(spacing: .ryco.x1_5) { values() }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if edit != nil { RycoRowChevron() }
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.cardAlt, in: .rect))
    // Dimming would hide who reviews it.
    .allowsHitTesting(edit != nil)
    .accessibilityElement(children: .combine)
    .accessibilityHint(edit ?? "")
    .accessibilityRemoveTraits(edit == nil ? .isButton : [])
    .accessibilityIdentifier("pullrequest.\(kind.rawValue)")
  }
}

/// The chats that work on it.
struct LinkedChats: View {
  let title: String
  let chats: [PullRequestsLinkedChat]

  var body: some View {
    RycoListSection(title) {
      ForEach(chats, id: \.self) { chat in
        RouteLink(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId)) {
          RycoListRow(chat.title, detail: chat.detail, symbol: "text.bubble") { RycoRowChevron() }
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("pullrequest.chat.\(chat.threadId)")
      }
    }
  }
}

/// Every layer of its stack, from the base up. Another one opens in this one's place.
struct StackCard: View {
  let stack: PullRequestsStack
  let route: ProjectPullRequestRoute

  @Environment(Stage.self) private var stage
  @State private var shown: String?

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol("square.stack.3d.up", size: 12).foregroundStyle(.ryco.iconMuted)
        Text(stack.title).rycoFont(.label, .bold).foregroundStyle(.ryco.foregroundMuted)
        Text(stack.base).rycoMono(.caption).foregroundStyle(.ryco.foregroundTertiary).lineLimit(1)
      }
      .padding(.horizontal, .ryco.x5)
      ScrollView(.horizontal) {
        HStack(spacing: .ryco.x2) {
          ForEach(stack.layers, id: \.number) { layer in
            Button {
              open(layer)
            } label: {
              self.layer(layer)
            }
            .buttonStyle(.rycoPress)
            .allowsHitTesting(!layer.current)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(layer.accessibilityLabel)
            .accessibilityAddTraits(layer.current ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("pullrequest.layer.\(layer.number)")
          }
        }
        .scrollTargetLayout()
        .padding(.horizontal, .ryco.listInset)
      }
      .scrollIndicators(.hidden)
      .scrollPosition(id: $shown, anchor: .trailing)
      // The one that is open may be far up.
      .onAppear { shown = stack.layers.first(where: \.current)?.number }
    }
  }

  private func layer(_ layer: PullRequestsStackLayer) -> some View {
    HStack(spacing: .ryco.x2) {
      PullRequestSymbol(glyph: layer.glyph, size: 14)
      Text(layer.reference).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted).fixedSize()
      Text(layer.title)
        .rycoFont(.label, layer.current ? .bold : .regular)
        .foregroundStyle(layer.current ? .ryco.foreground : .ryco.foregroundSecondary)
        .lineLimit(1)
    }
    .padding(.horizontal, .ryco.x3)
    .frame(minHeight: .ryco.touchTarget)
    .frame(maxWidth: 260)
    .fixedSize(horizontal: true, vertical: false)
    .background(layer.current ? .ryco.subtleStrong : .ryco.card, in: .ryco(.control))
  }

  private func open(_ layer: PullRequestsStackLayer) {
    guard !stage.path.isEmpty else { return }
    stage.path[stage.path.count - 1] = AnyRoute(
      ProjectPullRequestRoute(
        environmentId: route.environmentId, projectId: route.projectId, number: layer.number))
  }
}
