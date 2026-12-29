import RycoDesign
import RycoRuntime
import SwiftUI

/// Where a checkout stands, and what can be done about it.
struct SourceControlScreen: View {
  let place: SourceControlPlace

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var runner = SourceControlRunner()

  var body: some View {
    TopicReader(place.status) { store, state in
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x5) {
          SourceControlOutcome(runner: runner)
          if let notice = state.notice {
            Text(notice)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .fixedSize(horizontal: false, vertical: true)
              .accessibilityIdentifier("git.notice")
          }
          if let empty = state.empty {
            RycoEmptyState(
              empty.title, detail: empty.detail, variant: .plain,
              actionTitle: state.emptyAction?.title ?? state.retryLabel
            ) {
              if let action = state.emptyAction {
                run(action)
              } else {
                core.send(place.refresh)
              }
            }
            .disabled(state.emptyAction.map { !$0.enabled || runner.isBusy } ?? false)
            .padding(.vertical, .ryco.x10)
            .accessibilityIdentifier("git.empty")
          } else if state.ready {
            branch(state)
            actions(state)
            changes(state, files: store.lists.changes.rows.map(\.value))
            pullRequest(state)
            committed(state, files: store.lists.committed.rows.map(\.value))
          }
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.top, .ryco.x3)
        .padding(.bottom, .ryco.x10)
      }
      .refreshable { await core.attempt(place.refresh) }
      .overlay(alignment: .top) {
        if state.loading || state.progress != nil { RycoLoadingStrip() }
      }
      .navigationTitle(state.title)
    }
    .navigationTitle("")
    .sourceControlQuestion(runner, in: place, on: core)
  }

  private func run(_ action: SourceControlAction) { runner.run(action.id, in: place, on: core) }

  private func branch(_ state: SourceControlStatusTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      RouteLink(
        ProjectBranchesRoute(
          environmentId: place.environmentId, projectId: place.projectId,
          worktreeId: place.worktreeId)
      ) {
        HStack(spacing: .ryco.x3) {
          RycoSymbol("arrow.triangle.branch", size: 18).foregroundStyle(.ryco.iconMuted)
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(state.branch)
              .rycoFont(.body, .bold)
              .foregroundStyle(.ryco.foreground)
              .lineLimit(2)
            Text(state.progress ?? state.syncLabel)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          RycoRowChevron()
        }
        .padding(.ryco.x4)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .background(.ryco.card, in: .ryco(.card))
      .accessibilityLabel(state.branchAccessibilityLabel)
      .accessibilityValue(state.progress ?? state.syncLabel)
      .accessibilityIdentifier("git.branch")
      Text([state.projectLabel, state.placeLabel].filter { !$0.isEmpty }.joined(separator: "\n"))
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x2)
    }
  }

  @ViewBuilder private func actions(_ state: SourceControlStatusTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      if let commit = state.commit {
        Button(commit.title) {
          router.open(
            ProjectCommitRoute(
              environmentId: place.environmentId, projectId: place.projectId,
              worktreeId: place.worktreeId))
        }
        .buttonStyle(.rycoPrimary(.large))
        .disabled(!commit.enabled || runner.isBusy)
        .accessibilityIdentifier("git.commit")
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: .ryco.x3) { pullAndPush(state) }
        VStack(spacing: .ryco.x3) { pullAndPush(state) }
      }
      if let create = state.createPullRequest {
        VStack(alignment: .leading, spacing: .ryco.x1_5) {
          button(create, "arrow.triangle.pull")
          // It commits as well, which its name does not say.
          Text(create.detail)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.horizontal, .ryco.x2)
            .accessibilityHidden(true)
        }
      }
    }
  }

  @ViewBuilder private func pullAndPush(_ state: SourceControlStatusTopic.State) -> some View {
    if let pull = state.pull { button(pull, "arrow.down") }
    if let push = state.push { button(push, "arrow.up") }
  }

  private func button(_ action: SourceControlAction, _ icon: String) -> some View {
    Button { run(action) } label: {
      HStack(spacing: .ryco.x2) {
        if action.running {
          ProgressView().controlSize(.small).tint(.ryco.spinner)
        } else {
          RycoSymbol(icon, size: 14, weight: .semibold)
        }
        Text(action.title).rycoFont(.label, .bold)
      }
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x3)
      .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
      .background(.ryco.subtle, in: .ryco(.control))
      .opacity(action.enabled || action.running ? 1 : 0.45)
    }
    .buttonStyle(.rycoPress)
    .disabled(!action.enabled || runner.isBusy)
    .accessibilityHint(action.detail)
    .accessibilityIdentifier("git.\(action.id.rawValue)")
  }

  private func changes(
    _ state: SourceControlStatusTopic.State, files: [SourceControlChangedFile]
  ) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      heading(state.changesHeader)
      Text(state.changesLabel).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      if state.hasChanges {
        SourceControlFiles(files: files)
        RouteLink(
          ProjectChangesRoute(
            environmentId: place.environmentId, projectId: place.projectId,
            worktreeId: place.worktreeId)
        ) {
          HStack {
            Text(state.viewChangesLabel).rycoFont(.label, .bold)
            Spacer()
            RycoRowChevron()
          }
          .foregroundStyle(.ryco.foreground)
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("git.changes")
      }
    }
  }

  @ViewBuilder private func pullRequest(_ state: SourceControlStatusTopic.State) -> some View {
    if let pullRequest = state.pullRequest {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        heading(state.pullRequestHeader)
        RouteLink(
          ProjectPullRequestRoute(
            environmentId: place.environmentId, projectId: place.projectId,
            number: pullRequest.number)
        ) {
          HStack(spacing: .ryco.x3) {
            RycoSymbol("arrow.triangle.pull", size: 16).foregroundStyle(.ryco.iconMuted)
            VStack(alignment: .leading, spacing: .ryco.x0_5) {
              Text(pullRequest.title)
                .rycoFont(.body, .medium).foregroundStyle(.ryco.foreground).lineLimit(3)
              Text(pullRequest.detail)
                .rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            RycoRowChevron()
          }
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("git.pull-request")
      }
    }
  }

  @ViewBuilder private func committed(
    _ state: SourceControlStatusTopic.State, files: [SourceControlChangedFile]
  ) -> some View {
    if !files.isEmpty {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        heading(state.committedHeader)
        SourceControlFiles(files: files)
      }
    }
  }

  private func heading(_ title: String) -> some View {
    Text(title)
      .rycoFont(.footnote, .medium)
      .foregroundStyle(.ryco.foregroundMuted)
      .accessibilityAddTraits(.isHeader)
  }
}

/// The first files of a list; the review shows all of them.
private struct SourceControlFiles: View {
  let files: [SourceControlChangedFile]

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(spacing: 0) {
      ForEach(files.prefix(30), id: \.id) { file in
        let layout =
          textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
          : AnyLayout(HStackLayout(spacing: .ryco.x2))
        layout {
          (Text(file.folder).foregroundStyle(.ryco.foregroundMuted)
            + Text(file.name).foregroundStyle(.ryco.foreground))
            .rycoFont(.footnote)
            .lineLimit(2)
            .truncationMode(.head)
            .frame(maxWidth: .infinity, alignment: .leading)
          ChangeCounts(additions: file.additions, deletions: file.deletions)
        }
        .padding(.vertical, .ryco.x1_5)
        .accessibilityElement(children: .combine)
      }
      if files.count > 30 {
        Text("+ \(files.count - 30)")
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.vertical, .ryco.x1_5)
      }
    }
  }
}
