import RycoDesign
import RycoRuntime
import SwiftUI

/// The files something changed, with how much; a tap opens the file's diff.
struct ChangesScreen: View {
  let target: ReviewTarget
  @State private var scope: String
  @State private var query = ""

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize

  init(target: ReviewTarget, scope: String) {
    self.target = target
    _scope = State(initialValue: scope)
  }

  var body: some View {
    TopicReader(target.changes(scope)) { store, state in
      let files = store.lists.files.rows.map(\.value)
      let shown = matching(files)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          header(state, scopes: store.lists.scopes.rows.map(\.value))
          if let notice = state.notice {
            Text(notice)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.bottom, .ryco.x3)
              .accessibilityIdentifier("review.notice")
          }
          if let empty = state.empty {
            RycoEmptyState(
              empty.title, detail: empty.detail, variant: .plain, actionTitle: empty.retryLabel
            ) {
              core.send(refresh)
            }
            .padding(.vertical, .ryco.x10)
            .accessibilityIdentifier("review.empty")
          } else {
            if files.count > 8 {
              RycoSearchField(state.searchPlaceholder, text: $query)
                .padding(.bottom, .ryco.x2)
                .accessibilityIdentifier("review.search")
            }
            if shown.isEmpty, !files.isEmpty {
              RycoEmptyState(state.noMatch.title, detail: state.noMatch.detail, variant: .plain)
                .padding(.vertical, .ryco.x10)
            }
            ForEach(shown, id: \.id) { file in
              RouteLink(ReviewFileRoute(target: target, scope: state.scope, file: file.id)) {
                ChangedFileRow(file: file)
              }
              .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .ryco(.control)))
              .accessibilityLabel(file.accessibilityLabel)
              .accessibilityIdentifier("review.file.\(file.id)")
            }
          }
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.bottom, .ryco.x10)
      }
      .scrollDismissesKeyboard(.immediately)
      .refreshable { await core.attempt(refresh) }
      .overlay(alignment: .top) { if state.loading { RycoLoadingStrip() } }
      .navigationTitle(state.title)
    }
    .navigationTitle("")
  }

  private var refresh: ReviewRefreshCommand {
    ReviewRefreshCommand(
      environmentId: target.environmentId, threadId: target.threadId, projectId: target.projectId,
      worktreeId: target.worktreeId, scope: scope)
  }

  private func matching(_ files: [ReviewChangedFile]) -> [ReviewChangedFile] {
    let query = query.trimmingCharacters(in: .whitespaces)
    return query.isEmpty ? files : files.filter { $0.id.localizedCaseInsensitiveContains(query) }
  }

  private func header(_ state: ReviewChangesTopic.State, scopes: [ReviewScope]) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x2) {
        totals(state).lineLimit(1)
        Spacer(minLength: .ryco.x2)
        picker(state, scopes)
      }
      VStack(alignment: .leading, spacing: .ryco.x1) {
        totals(state)
        picker(state, scopes)
      }
    }
    .frame(minHeight: .ryco.touchTarget)
    .padding(.vertical, .ryco.x2)
  }

  private func totals(_ state: ReviewChangesTopic.State) -> some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x2))
    return layout {
      Text(state.summary).rycoFont(.label, .bold).foregroundStyle(.ryco.foreground)
      ChangeCounts(additions: state.additions, deletions: state.deletions)
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("review.summary")
  }

  @ViewBuilder private func picker(
    _ state: ReviewChangesTopic.State, _ scopes: [ReviewScope]
  ) -> some View {
    if scopes.count > 1 {
      RycoMenu(
        scopes.map {
          RycoMenuAction(
            id: $0.id, title: $0.title, subtitle: $0.detail.isEmpty ? nil : $0.detail,
            isOn: $0.id == state.scope)
        }
      ) { scope = $0 } label: {
        HStack(spacing: .ryco.x1_5) {
          Text(state.scopeTitle).rycoFont(.label, .medium).lineLimit(1)
          RycoSymbol("chevron.down", size: 11, weight: .semibold)
        }
        .foregroundStyle(.ryco.foregroundSecondary)
        .padding(.horizontal, .ryco.x3)
        .frame(minHeight: 34)
        .background(.ryco.subtle, in: .capsule)
        .contentShape(RycoTouchShape(.capsule))
      }
      .accessibilityLabel("\(state.scopeLabel), \(state.scopeTitle)")
      .accessibilityIdentifier("review.scope")
    }
  }
}

private struct ChangedFileRow: View {
  let file: ReviewChangedFile

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    HStack(spacing: .ryco.x3) {
      FileStatusMark(status: file.status.rawValue)
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(file.name)
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(2)
        if !file.folder.isEmpty {
          Text(file.folder)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(1)
            .truncationMode(.head)
        }
        if textSize.isAccessibilitySize { counts }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if !textSize.isAccessibilitySize { counts }
      RycoRowChevron()
    }
    .padding(.vertical, .ryco.x2_5)
    .frame(minHeight: 52)
    .contentShape(.rect)
  }

  @ViewBuilder private var counts: some View {
    if let binary = file.binaryLabel {
      Text(binary).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
    } else {
      ChangeCounts(additions: file.additions, deletions: file.deletions)
    }
  }
}

/// What happened to a file, as Git's letter for it.
struct FileStatusMark: View {
  /// `added`, `deleted`, `modified` or `renamed`.
  let status: String

  var body: some View {
    Text(status.prefix(1).uppercased())
      .rycoMono(.footnote)
      .foregroundStyle(tone)
      .padding(.horizontal, .ryco.x1)
      .frame(minWidth: 22, minHeight: 22)
      .background(.ryco.subtle, in: .rect(cornerRadius: 6))
  }

  private var tone: Color {
    switch status {
    case "added": .ryco.diffAdd
    case "deleted": .ryco.diffDel
    default: .ryco.foregroundMuted
    }
  }
}

/// "+12 −3"; nothing for a side that is unknown.
struct ChangeCounts: View {
  let additions: Int?
  let deletions: Int?

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      if let additions { Text("+\(additions)").foregroundStyle(.ryco.diffAdd) }
      if let deletions { Text("−\(deletions)").foregroundStyle(.ryco.diffDel) }
    }
    .rycoMono(.footnote)
    .lineLimit(1)
    .minimumScaleFactor(0.5)
    .fixedSize(horizontal: !textSize.isAccessibilitySize, vertical: true)
  }
}
