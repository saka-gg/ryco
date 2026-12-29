import RycoDesign
import RycoRuntime
import SwiftUI

/// State, order, two narrowings and the repository's labels. Changes apply as they are made.
struct PullRequestFilterSheet: View {
  let store: TopicStore<PullRequestsListTopic>
  let state: PullRequestsListTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    // What a tap changed comes back with the topic.
    let state = store.state ?? state
    let (filters, words) = (state.filters, state.words)
    NavigationStack {
      ScrollView {
        LazyVStack(spacing: .ryco.x6) {
          RycoListSection(words.filterState) {
            ForEach(filters.states, id: \.id) { option in
              PullRequestChoiceRow(option.label, isSelected: option.selected) {
                change(.state(.init(id: option.id)))
              }
              .accessibilityIdentifier("pullrequests.filter.state.\(option.id)")
            }
          }
          RycoListSection(words.filterSort) {
            ForEach(filters.sorts, id: \.id) { option in
              PullRequestChoiceRow(option.label, isSelected: option.selected) {
                change(.sort(.init(id: option.id)))
              }
              .accessibilityIdentifier("pullrequests.filter.sort.\(option.id)")
            }
          }
          RycoListSection(words.filterShow) {
            toggle(
              words.failingOnly, detail: filters.failingOnlyBlocked, isOn: filters.failingOnly
            ) { change(.failingOnly(.init(on: $0))) }
            .disabled(filters.failingOnlyBlocked != nil)
            .accessibilityIdentifier("pullrequests.filter.failing")
            toggle(words.hideDrafts, detail: nil, isOn: filters.hideDrafts) {
              change(.hideDrafts(.init(on: $0)))
            }
            .accessibilityIdentifier("pullrequests.filter.drafts")
          }
          if !filters.labels.isEmpty {
            RycoListSection(words.labels) {
              ForEach(filters.labels, id: \.name) { label in
                PullRequestChoiceRow(label.name, color: label.color, isSelected: label.selected) {
                  change(.label(.init(name: label.name)))
                }
              }
            }
          }
        }
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x4)
      }
      .navigationTitle(words.filters)
      .navigationBarTitleDisplayMode(.inline)
      .screenBackground()
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            change(.reset(.init()))
          } label: {
            RycoBarLabel(words.reset)
          }
          .disabled(filters.active == 0)
          .accessibilityIdentifier("pullrequests.filter.reset")
        }
        RycoDismissButton(.done) { dismiss() }
      }
      .tint(.ryco.foreground)
    }
  }

  private func change(_ change: PullRequestsFilterChange) {
    core.send(PullRequestsChangeFilterCommand(change: change))
  }

  private func toggle(
    _ title: String, detail: String?, isOn: Bool, set: @escaping (Bool) -> Void
  ) -> some View {
    Toggle(isOn: Binding { isOn } set: { set($0) }) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(title).rycoFont(size: 17, lineHeight: 23).foregroundStyle(.ryco.foreground)
        if let detail {
          Text(detail).rycoFont(size: 12, lineHeight: 16).foregroundStyle(.ryco.foregroundMuted)
        }
      }
    }
    .tint(.ryco.switchActive)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 52)
  }
}

/// A line of a `RycoListSection` that can be chosen.
struct PullRequestChoiceRow: View {
  let title: String
  let detail: String?
  let color: String?
  let isSelected: Bool
  let action: () -> Void

  init(
    _ title: String, detail: String? = nil, color: String? = nil, isSelected: Bool,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.detail = detail
    self.color = color
    self.isSelected = isSelected
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      HStack(spacing: 0) {
        if let color = color.flatMap({ Color(css: $0) }) {
          Circle().fill(color).frame(width: 10, height: 10).padding(.leading, .ryco.x4)
        }
        RycoListRow(title, detail: detail) {
          if isSelected { RycoSymbol("checkmark", size: 16).foregroundStyle(.ryco.icon) }
        }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .accessibilityAddTraits(isSelected ? .isSelected : [])
  }
}
