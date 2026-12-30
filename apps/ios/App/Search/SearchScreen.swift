import RycoDesign
import RycoRuntime
import SwiftUI

/// One search across chats, message text, pull requests and tasks.
struct SearchScreen: View {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var question: SearchAskCommand
  @State private var search: TopicStore<SearchScreenTopic>?

  init(text: String) {
    _question = State(
      initialValue: SearchAskCommand(text: text, filter: .everything, repositories: .selected))
  }

  var body: some View {
    // One container, so that `onChange` belongs to it and not to each branch.
    ZStack {
      switch search?.status {
      case nil, .loading:
        ProgressView().tint(.ryco.spinner)
      case .failed(let error):
        if let search { TopicFailureView(error: error, store: search) }
      case .showing(let state, _):
        SearchPage(state: state, question: $question)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .topicFailureBanner(search)
    .onChange(of: question, initial: true) {
      core.keep(question)
      // Only now, so that no question of an earlier visit is answered first.
      if search == nil { search = core.subscribe(to: SearchScreenTopic()) }
    }
    // A link can open a second one on another tab. The core has one question, that of the one seen.
    .onChange(of: isInFront) { if isInFront { core.keep(question) } }
    .onChange(of: router.top.path.last?.name == SearchRoute.name, initial: true) { _, isFocused in
      core.keep(SearchSetFocusedCommand(focused: isFocused))
    }
  }

  private var isInFront: Bool { router.top === stage && stage.path.last?.name == SearchRoute.name }
}

private struct SearchPage: View {
  let state: SearchScreenTopic.State
  @Binding var question: SearchAskCommand

  @FocusState private var isTyping: Bool
  @State private var hasFocusedOnce = false

  var body: some View {
    VStack(spacing: 0) {
      RycoSearchField(state.placeholder, text: $question.text, label: state.fieldLabel)
        .focused($isTyping)
        .accessibilityIdentifier("search.field")
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x2)
      RycoChipBar(
        state.scopes.map { RycoChoice($0.label, value: $0.filter) }, selection: $question.filter
      )
      .accessibilityLabel(state.scopesLabel)
      .accessibilityIdentifier("search.scopes")
      .padding(.bottom, .ryco.x2)
      if question.filter == .pullRequests {
        RycoChipBar(
          state.repositories.map { RycoChoice($0.label, value: $0.repositories) },
          selection: $question.repositories
        )
        .accessibilityLabel(state.repositoriesLabel)
        .accessibilityIdentifier("search.repositories")
        .padding(.bottom, .ryco.x2)
      }
      ScrollView {
        LazyVStack(spacing: 0) {
          if let notice = state.notice { SearchNoticeRow(notice: notice) }
          ForEach(state.sections, id: \.scope) { section in
            SearchSectionView(section: section, query: state.query ?? "") {
              question.filter = section.filter
            }
          }
          empty
        }
        .padding(.bottom, .ryco.x6)
      }
      .scrollDismissesKeyboard(.immediately)
      .accessibilityIdentifier("search.screen")
    }
    .onAppear {
      // Not again when a result is left: its reader looks at the results.
      guard !hasFocusedOnce else { return }
      hasFocusedOnce = true
      isTyping = true
    }
  }

  @ViewBuilder private var empty: some View {
    switch state.empty {
    case .copy(let empty):
      RycoEmptyState(empty.copy.title, detail: empty.copy.detail, variant: .plain)
        .padding(.horizontal, .ryco.listInset)
        .padding(.top, 48)
        .accessibilityIdentifier("search.empty")
    case .searching(let searching):
      ProgressView().tint(.ryco.spinner)
        .padding(.top, 64)
        .accessibilityLabel(searching.label)
        .accessibilityIdentifier("search.searching")
    case nil: EmptyView()
    }
  }
}

/// That some of it is saved, or could not be read, with a way to ask again.
private struct SearchNoticeRow: View {
  let notice: SearchScreenTopicStateNotice

  @Environment(RycoCore.self) private var core

  var body: some View {
    HStack(spacing: .ryco.x3) {
      Text(notice.text)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("search.notice")
      if let label = notice.actionLabel {
        Button {
          core.send(SearchRefreshCommand())
        } label: {
          Text(label)
            .rycoFont(.caption, .bold)
            .foregroundStyle(.ryco.accentStrong)
            .frame(minHeight: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("search.refresh")
      }
    }
    .padding(.horizontal, .ryco.x5)
    .padding(.top, .ryco.x2)
  }
}

private struct SearchSectionView: View {
  let section: SearchSection
  let query: String
  let showAll: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: .ryco.x2) {
        Text(section.title)
          .rycoFont(.caption, .medium)
          .textCase(.uppercase)
          .foregroundStyle(.ryco.foregroundTertiary)
          // Spoken as it is written, not letter by letter.
          .accessibilityLabel(section.title)
          .accessibilityAddTraits(.isHeader)
        if section.loading { ProgressView().controlSize(.small).tint(.ryco.spinner) }
      }
      .padding(.horizontal, .ryco.x5)
      .padding(.bottom, .ryco.x2)
      if !section.results.isEmpty {
        VStack(spacing: 0) {
          ForEach(section.results, id: \.id) { result in
            if result.id != section.results.first?.id {
              Rectangle().fill(.ryco.borderSubtle).frame(height: 1)
            }
            SearchResultRow(result: result, query: query)
          }
        }
        .background(.ryco.card)
        .clipShape(.ryco(.card))
        .padding(.horizontal, .ryco.listInset)
      }
      if let label = section.showAllLabel {
        Button(action: showAll) {
          Text(label)
            .rycoFont(.footnote, .medium)
            .foregroundStyle(.ryco.accentStrong)
            .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .padding(.horizontal, .ryco.x5)
        .accessibilityIdentifier("search.show-all.\(section.scope.rawValue)")
      }
    }
    .padding(.top, .ryco.x3)
  }
}

private struct SearchResultRow: View {
  let result: SearchResult
  let query: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    Button {
      core.send(SearchOpenedCommand(resultId: result.id))
      router.open(result.target.route)
    } label: {
      HStack(alignment: .top, spacing: .ryco.x3) {
        // The heading says it too, and large text needs the room.
        if !textSize.isAccessibilitySize {
          RycoSymbol(result.symbol, size: 15)
            .foregroundStyle(.ryco.iconMuted)
            .frame(width: 20, height: 20)
        }
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          RycoHighlightedText(
            result.title, query: query, style: .footnote, weight: .medium, color: .ryco.foreground
          )
          .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
          if let label = result.temporaryLabel {
            HStack(spacing: .ryco.x1) {
              RycoLineIcon(.temporary, size: 13)
              Text(label).rycoFont(.caption)
            }
            .foregroundStyle(.ryco.foregroundTertiary)
          }
          if let snippet = result.snippet {
            RycoHighlightedText(snippet, query: query)
              .lineLimit(textSize.isAccessibilitySize ? 4 : 2)
          }
          if let detail = result.detail { tertiary(detail).lineLimit(textSize.isAccessibilitySize ? 3 : 1) }
          // Beside the title there is no room for it at these sizes.
          if textSize.isAccessibilitySize, let trailing = result.trailing { tertiary(trailing) }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if !textSize.isAccessibilitySize, let trailing = result.trailing { tertiary(trailing) }
      }
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.cardAlt, in: .rect))
    .accessibilityLabel(result.accessibilityLabel)
    .accessibilityIdentifier("search.result.\(result.id)")
  }

  private func tertiary(_ text: String) -> some View {
    Text(text).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
  }
}

extension SearchSection {
  /// The scope alone.
  fileprivate var filter: SearchFilter {
    switch scope {
    case .chats: .chats
    case .messages: .messages
    case .pullRequests: .pullRequests
    case .tasks: .tasks
    }
  }
}

extension SearchTarget {
  fileprivate var route: any AppRoute {
    switch self {
    case .chat(let chat):
      ThreadRoute(
        environmentId: chat.environmentId, threadId: chat.threadId, messageId: chat.messageId)
    case .task(let task): TaskDetailRoute(environmentId: task.environmentId, taskId: task.taskId)
    case .pullRequest(let pull):
      ProjectPullRequestRoute(
        environmentId: pull.environmentId, projectId: pull.projectId, number: pull.number)
    }
  }
}
