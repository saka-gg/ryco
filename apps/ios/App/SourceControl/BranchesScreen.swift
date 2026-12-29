import RycoDesign
import RycoRuntime
import SwiftUI

/// The branches of a checkout: search, switch, or create the one the search names.
struct BranchesScreen: View {
  let place: SourceControlPlace

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var runner = CommandRunner()
  @State private var query = ""
  /// `query` once the reader paused.
  @State private var asked = ""
  @State private var prompt = ""

  var body: some View {
    VStack(spacing: 0) {
      // Outside the reader: each search is another topic, and the field keeps the keyboard.
      RycoSearchField(prompt, text: $query)
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x2)
        .accessibilityIdentifier("branches.search")
      if let error = runner.error {
        RycoErrorBanner(error)
          .padding(.horizontal, .ryco.pageInset)
          .padding(.bottom, .ryco.x2)
          .accessibilityIdentifier("branches.failure")
      }
      TopicReader(topic, isSteady: true) { store, state in
        list(
          state, local: store.lists.local.rows.map(\.value),
          remote: store.lists.remote.rows.map(\.value)
        )
        .navigationTitle(state.title)
        .onChange(of: state.searchPlaceholder, initial: true) { prompt = state.searchPlaceholder }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .navigationTitle("")
    .interactiveDismissDisabled(runner.isBusy)
    .task(id: query) {
      try? await Task.sleep(for: .milliseconds(200))
      if !Task.isCancelled { asked = query.trimmingCharacters(in: .whitespaces) }
    }
  }

  private var topic: SourceControlBranchesTopic {
    SourceControlBranchesTopic(
      environmentId: place.environmentId, projectId: place.projectId,
      worktreeId: place.worktreeId, query: asked)
  }

  private func list(
    _ state: SourceControlBranchesTopic.State, local: [SourceControlBranch],
    remote: [SourceControlBranch]
  ) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let error = state.error {
          RycoErrorBanner(error)
            .padding(.bottom, .ryco.x3)
            .accessibilityIdentifier("branches.error")
          if let retry = state.retryLabel {
            Button(retry) { core.send(place.refresh) }
              .buttonStyle(.rycoPrimary(.compact))
              .padding(.bottom, .ryco.x3)
          }
        }
        if let notice = state.notice {
          Text(notice)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x3)
            .accessibilityIdentifier("branches.notice")
        }
        if let progress = state.progress {
          HStack(spacing: .ryco.x2) {
            ProgressView().controlSize(.small).tint(.ryco.spinner)
            Text(progress).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
          .padding(.bottom, .ryco.x3)
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("branches.progress")
        }
        if let problem = state.problem {
          Text(problem)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x3)
        }
        if let name = state.createName {
          Button { create(name) } label: {
            HStack(spacing: .ryco.x3) {
              RycoSymbol("plus", size: 16, weight: .semibold)
              Text(state.createLabel).rycoFont(.body, .bold).multilineTextAlignment(.leading)
              Spacer(minLength: 0)
            }
            .foregroundStyle(.ryco.foreground)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x2_5)
            .frame(minHeight: .ryco.touchTarget)
            .background(.ryco.subtle, in: .ryco(.control))
            .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .disabled(runner.isBusy)
          .padding(.bottom, .ryco.x3)
          .accessibilityIdentifier("branches.create")
        }
        if let empty = state.empty {
          RycoEmptyState(empty.title, detail: empty.detail, variant: .plain)
            .padding(.vertical, .ryco.x8)
        }
        section(state.localHeader, local)
        section(state.remoteHeader, remote)
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.interactively)
    .overlay(alignment: .top) { if state.loading { RycoLoadingStrip() } }
  }

  @ViewBuilder private func section(_ title: String, _ branches: [SourceControlBranch])
    -> some View
  {
    if !branches.isEmpty {
      Text(title)
        .rycoFont(.footnote, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityAddTraits(.isHeader)
        .padding(.top, .ryco.x3)
        .padding(.bottom, .ryco.x1)
      ForEach(branches, id: \.id) { branch in
        Button { open(branch) } label: { row(branch) }
          .buttonStyle(.rycoPress)
          .disabled(!branch.enabled || branch.current || runner.isBusy)
          .accessibilityAddTraits(branch.current ? .isSelected : [])
          .accessibilityIdentifier("branches.row.\(branch.id)")
      }
    }
  }

  private func row(_ branch: SourceControlBranch) -> some View {
    HStack(spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(branch.name)
          .rycoFont(.body, .medium).foregroundStyle(.ryco.foreground).lineLimit(2)
        if !branch.detail.isEmpty {
          Text(branch.detail)
            .rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted).lineLimit(2)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if branch.current {
        RycoSymbol("checkmark", size: 15, weight: .semibold).foregroundStyle(.ryco.icon)
      }
    }
    .padding(.vertical, .ryco.x2)
    .frame(minHeight: .ryco.touchTarget)
    .opacity(branch.enabled || branch.current ? 1 : 0.45)
    .contentShape(.rect)
  }

  private func open(_ branch: SourceControlBranch) {
    runner.run(
      SourceControlSwitchBranchCommand(
        environmentId: place.environmentId, projectId: place.projectId,
        worktreeId: place.worktreeId, branch: branch.name), on: core,
      then: { router.close(.projectBranches) })
  }

  private func create(_ name: String) {
    runner.run(
      SourceControlCreateBranchCommand(
        environmentId: place.environmentId, projectId: place.projectId,
        worktreeId: place.worktreeId, branch: name), on: core,
      then: { router.close(.projectBranches) })
  }
}
