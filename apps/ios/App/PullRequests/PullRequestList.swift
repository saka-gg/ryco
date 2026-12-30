import RycoDesign
import RycoRuntime
import SwiftUI

struct PullRequestList: View {
  let store: TopicStore<PullRequestsListTopic>
  let state: PullRequestsListTopic.State
  let viewId: String
  /// The tab has a title and pickers of its own; a project's list has the bar's.
  let isTab: Bool

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var position = ScrollPosition(idType: RowID.self)
  @State private var isTitleCollapsed = false
  @State private var isSearching = false
  @State private var query = ""
  @State private var showsFilters = false
  @FocusState private var searchIsFocused: Bool

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 0) {
        header
        if let project = state.project {
          ForEach(store.lists.rows.rows) { PullRequestListRowView(row: $0, project: project, words: state.words) }
        }
        if let offline = state.offline { KeptPullRequests(offline: offline) }
        if let empty = state.empty { EmptyPullRequests(empty: empty, viewId: viewId, loading: state.words.loading) }
      }
      .padding(.bottom, .ryco.x10)
    }
    .scrollPosition($position)
    .scrollDismissesKeyboard(.immediately)
    .refreshable { await core.attempt(PullRequestsRefreshCommand(viewId: viewId)) }
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > RycoLargeTitle.collapseOffset
    } action: { _, collapsed in
      isTitleCollapsed = collapsed
    }
    .modifier(TabTitle(title: state.words.title, isTab: isTab, isCollapsed: isTitleCollapsed))
    .toolbar { toolbar }
    .sheet(isPresented: $showsFilters) {
      PullRequestFilterSheet(store: store, state: state)
    }
    .onChange(of: stage.scrollsToTop) {
      withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
        position.scrollTo(edge: .top)
      }
    }
    .onChange(of: isSearching ? query : nil) { _, query in
      core.send(PullRequestsSearchCommand(viewId: viewId, query: query))
    }
    .accessibilityIdentifier("pullrequests.list")
  }

  // MARK: Header

  private var header: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      if isSearching {
        searchField
      } else if isTab {
        VStack(alignment: .leading, spacing: 0) {
          RycoLargeTitle(state.words.title)
          if state.repositoryId != nil { RepositoryPicker(state: state) }
        }
      }
      if !state.segments.isEmpty { segments }
      VStack(alignment: .leading, spacing: .ryco.x2) {
        if let notice = state.notice {
          PullRequestNoticeRow(text: notice.text, action: notice.action?.label) {
            core.send(PullRequestsAnswerNoticeCommand(viewId: viewId))
          }
        }
        if let viewer = state.viewerNotice { PullRequestNoticeRow(text: viewer, symbol: "eye") }
        if let error = state.error { RycoErrorBanner(error) }
        if let paused = state.paused {
          Text(paused).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .padding(.horizontal, .ryco.listInset)
    }
    .padding(.top, isTab ? 0 : .ryco.x2)
    .padding(.bottom, .ryco.x1)
  }

  private var segments: some View {
    RycoChipBar(
      state.segments.map { RycoChoice($0.label, value: $0.segment, count: $0.count) },
      selection: Binding {
        state.segment
      } set: {
        core.send(PullRequestsSelectSegmentCommand(segment: $0))
      }
    )
    .sensoryFeedback(.selection, trigger: state.segment)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(state.words.segments)
  }

  private var searchField: some View {
    HStack(spacing: .ryco.x2) {
      RycoSearchField(state.searchPlaceholder, text: $query)
        .focused($searchIsFocused)
        .onAppear { searchIsFocused = true }
        .accessibilityIdentifier("pullrequests.search.field")
      Button {
        isSearching = false
        query = ""
      } label: {
        Text(state.words.cancel)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .frame(minHeight: .ryco.touchTarget)
          .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityIdentifier("pullrequests.search.cancel")
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x2)
  }

  // MARK: Bar

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if isTab, !state.machines.isEmpty {
      if #available(iOS 26, *) {
        // The picker draws its own avatar and pill.
        ToolbarItem(placement: .topBarLeading) { machinePicker }
          .sharedBackgroundVisibility(.hidden)
      } else {
        ToolbarItem(placement: .topBarLeading) { machinePicker }
      }
    }
    ToolbarItem(placement: .topBarTrailing) {
      HStack(spacing: .ryco.x1) {
        RycoHeaderIconButton(state.words.search, systemImage: "magnifyingglass") {
          isSearching = true
          position.scrollTo(edge: .top)
        }
        .disabled(isSearching)
        .accessibilityIdentifier("pullrequests.search")
        RycoHeaderIconButton(
          state.words.filters, systemImage: "line.3.horizontal.decrease",
          isActive: state.filters.active > 0, badge: state.filters.active
        ) { showsFilters = true }
        .accessibilityIdentifier("pullrequests.filters")
      }
    }
  }

  private var machinePicker: some View {
    RycoMachinePicker(
      state.machines.map(RycoMachine.init),
      selection: Binding {
        state.selectedMachineId
      } set: {
        core.send(PullRequestsSelectMachineCommand(environmentId: $0))
      },
      title: state.pickerTitle,
      allStatus: state.machinesStatus, allDetail: state.machinesDetail
    ) {
      router.open(ConnectionsRoute())
    }
    .accessibilityIdentifier("pullrequests.machines")
  }
}

private struct TabTitle: ViewModifier {
  let title: String
  let isTab: Bool
  let isCollapsed: Bool

  func body(content: Content) -> some View {
    if isTab {
      content
        .navigationTitle(title)
        .toolbar {
          ToolbarItem(placement: .principal) {
            // Between the machine and two buttons there is little room.
            Text(title)
              .rycoFont(.body, .bold)
              .foregroundStyle(.ryco.foreground)
              .lineLimit(1)
              .minimumScaleFactor(0.6)
              .opacity(isCollapsed ? 1 : 0)
              .accessibilityHidden(!isCollapsed)
          }
        }
    } else {
      content.navigationTitle(title)
    }
  }
}

extension RycoMachine {
  init(_ machine: PullRequestsMachine) {
    let tone: RycoMachineTone =
      switch machine.tone {
      case .connected: .connected
      case .connecting: .connecting
      case .offline: .offline
      }
    self.init(
      id: machine.id, name: machine.label,
      kind: RycoMachineKind(rawValue: machine.kind.rawValue) ?? .desktop,
      kindName: machine.detail, tone: tone, state: machine.status)
  }
}

private struct RepositoryPicker: View {
  let state: PullRequestsListTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var isOpen = false

  var body: some View {
    Button {
      isOpen = true
    } label: {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol("folder", size: 14).foregroundStyle(.ryco.iconMuted)
        Text(state.repositoryLabel)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
          .truncationMode(.middle)
        RycoSymbol("chevron.down", size: 10).foregroundStyle(.ryco.iconSubtle)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: 34)
      .background(.ryco.subtle, in: .capsule)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .padding(.horizontal, .ryco.listInset)
    .accessibilityLabel(state.repositoryAccessibilityLabel)
    .accessibilityIdentifier("pullrequests.repository")
    .rycoPopover(isPresented: $isOpen, width: 320) {
      RycoMenuPanel(
        state.repositories.map {
          RycoMenuAction(
            id: $0.id, title: $0.title, subtitle: $0.note, isOn: $0.id == state.repositoryId)
        },
        title: state.pickerTitle,
        searchPrompt: state.repositories.count > 8 ? state.words.searchRepositories : nil,
        onSelect: { core.send(PullRequestsSelectRepositoryCommand(repositoryId: $0)) })
    }
  }
}

/// Pull requests that left the saved list, but whose changes are on this phone.
private struct KeptPullRequests: View {
  let offline: PullRequestsOfflinePullRequests

  var body: some View {
    RycoListSection(offline.title) {
      ForEach(offline.items, id: \.id) { item in
        RouteLink(
          ProjectPullRequestRoute(
            environmentId: item.environmentId, projectId: item.projectId,
            number: item.number, tab: "files")
        ) {
          RycoListRow(item.reference, symbol: "arrow.down.circle") { RycoRowChevron() }
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("pullrequests.kept.\(item.number)")
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x4)
  }
}

private struct EmptyPullRequests: View {
  let empty: PullRequestsEmpty
  let viewId: String
  /// What VoiceOver says while the first read is under way.
  let loading: String

  @Environment(RycoCore.self) private var core

  var body: some View {
    switch empty.kind {
    case .loadingRows:
      LoadingRows().accessibilityLabel(loading)
    case .plain, .card:
      RycoEmptyState(
        empty.title, detail: empty.detail, variant: empty.kind == .card ? .card : .plain,
        actionTitle: empty.retryLabel ?? empty.resetLabel
      ) {
        if empty.retryLabel != nil {
          core.send(PullRequestsRefreshCommand(viewId: viewId))
        } else {
          core.send(PullRequestsChangeFilterCommand(change: .reset(.init())))
        }
      }
      .padding(.horizontal, .ryco.x6)
      .padding(.vertical, 56)
      .accessibilityIdentifier("pullrequests.empty")
    }
  }
}

/// Where the rows will be, while the first read is under way.
private struct LoadingRows: View {
  var body: some View {
    VStack(spacing: .ryco.x6) {
      ForEach(0..<5, id: \.self) { index in
        HStack(alignment: .top, spacing: .ryco.x3) {
          Circle().fill(.ryco.subtle).frame(width: 20, height: 20)
          VStack(alignment: .leading, spacing: .ryco.x2) {
            Capsule().fill(.ryco.subtle).frame(width: 90, height: 10)
            Capsule().fill(.ryco.subtle).frame(maxWidth: index.isMultiple(of: 2) ? 260 : 200)
              .frame(height: 14)
            Capsule().fill(.ryco.subtle).frame(width: 150, height: 10)
          }
          Spacer(minLength: 0)
        }
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x5)
    .accessibilityElement()
  }
}
