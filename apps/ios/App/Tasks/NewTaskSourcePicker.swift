import RycoDesign
import RycoRuntime
import SwiftUI

/// What a task can start from: the project's branches, open pull requests, issues and work items.
struct NewTaskSourcePicker: View {
  let formId: String
  /// A row was taken; the form shows it.
  let onPick: () -> Void

  var body: some View {
    TopicReader(NewTaskSourcesTopic(formId: formId)) { store, state in
      NewTaskSourceList(formId: formId, store: store, state: state, onPick: onPick)
        .navigationTitle(state.title)
    }
    .screenBackground()
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct NewTaskSourceList: View {
  let formId: String
  let store: TopicStore<NewTaskSourcesTopic>
  let state: NewTaskSourcesTopic.State
  let onPick: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var query = ""
  @State private var picks = 0

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x1) {
        if let note = state.note {
          Text(note)
            .rycoFont(.caption)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.horizontal, .ryco.x1)
            .padding(.bottom, .ryco.x1)
            .accessibilityIdentifier("newtask.source.note")
        }
        if state.loading {
          ProgressView()
            .tint(.ryco.spinner)
            .frame(maxWidth: .infinity)
            .padding(.vertical, .ryco.x8)
        }
        if let empty = state.empty {
          RycoEmptyState(
            empty.title, detail: empty.detail, variant: .plain, actionTitle: empty.retry
          ) { core.send(NewTaskRefreshSourcesCommand(formId: formId)) }
          .padding(.vertical, .ryco.x8)
          .accessibilityIdentifier("newtask.source.empty")
        }
        ForEach(store.lists.rows.rows) { row in self.row(row.value) }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x3)
    }
    .scrollDismissesKeyboard(.immediately)
    .refreshable { await core.attempt(NewTaskRefreshSourcesCommand(formId: formId)) }
    // Before the inset: its parts have names of their own.
    .accessibilityIdentifier("newtask.source.list")
    .safeAreaInset(edge: .top, spacing: 0) { head }
    .sensoryFeedback(.selection, trigger: picks)
  }

  private var head: some View {
    VStack(spacing: .ryco.x3) {
      RycoChipBar(
        state.kinds.map { RycoChoice($0.label, value: $0.kind) },
        selection: Binding {
          state.kind
        } set: {
          query = ""
          core.send(NewTaskShowSourceKindCommand(formId: formId, kind: $0))
        }
      )
      .sensoryFeedback(.selection, trigger: state.kind)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("newtask.source.kinds")
      RycoSearchField(state.searchPrompt, text: $query)
        .onChange(of: query) {
          core.send(NewTaskSearchSourcesCommand(formId: formId, query: query))
        }
        .accessibilityIdentifier("newtask.source.search")
        .padding(.horizontal, .ryco.pageInset)
    }
    .padding(.vertical, .ryco.x2)
    .background(.ryco.screen)
  }

  private func row(_ source: NewTaskSourceRow) -> some View {
    Button {
      pick(source)
    } label: {
      HStack(spacing: .ryco.x3) {
        RycoSymbol(state.symbol, size: 16).foregroundStyle(.ryco.icon).frame(width: 24)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(source.title)
            .rycoFont(.footnote, .medium)
            .foregroundStyle(.ryco.foreground)
            .lineLimit(textSize.isAccessibilitySize ? nil : 2)
          if let detail = source.detail {
            Text(detail)
              .rycoFont(.caption)
              .foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
              .truncationMode(.middle)
          }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if source.selected { RycoSymbol("checkmark", size: 15).foregroundStyle(.ryco.icon) }
      }
    }
    .buttonStyle(.rycoCard)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(source.selected ? .isSelected : [])
    .accessibilityIdentifier("newtask.source.\(source.id)")
  }

  private func pick(_ source: NewTaskSourceRow) {
    Task {
      let answer = await core.attempt(NewTaskPickSourceCommand(formId: formId, id: source.id))
      guard answer?.done == true else { return }
      picks += 1
      onPick()
    }
  }
}
