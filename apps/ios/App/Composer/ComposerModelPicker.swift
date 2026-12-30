import RycoDesign
import RycoRuntime
import SwiftUI

/// The model picker: a tab for the favorites and each provider, a search over all of them, the
/// models, and the tuning dial for the one in use.
struct ComposerModelPicker: View {
  static let width: CGFloat = 320

  let choice: ComposerModelChoice
  /// Opens what fills the context, with all about the prompt cache; nil where there is no chat.
  var onContext: (() -> Void)?

  @Environment(\.dismiss) private var dismiss
  @Environment(Router.self) private var router
  @State private var tab: String?
  /// Opens once the picker is gone: two presentations cannot overlap.
  @State private var opensContext = false
  @State private var query = ""
  @State private var expandedLegacy: [String] = []
  @State private var store: TopicStore<ComposerModelsTopic>?
  /// Stays on screen until the next list is there.
  @State private var shown: TopicStore<ComposerModelsTopic>?

  private var topic: ComposerModelsTopic {
    ComposerModelsTopic(
      environmentId: choice.environmentId, threadId: choice.threadId, place: choice.place,
      tab: tab, query: query, expandedLegacy: expandedLegacy)
  }

  var body: some View {
    let list = store?.state == nil ? shown : store
    VStack(spacing: 0) {
      if let state = list?.state { tabs(state) }
      search
      if let notice = list?.state?.lockNotice {
        Text(notice)
          .rycoFont(.label, leading: .snug)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, .ryco.x3)
          .padding(.top, .ryco.x2)
      }
      ScrollViewReader { scroll in
        rows(list)
          .onChange(of: tab) { if let first = list?.lists.rows.rows.first { scroll.scrollTo(first.id) } }
      }
      ForEach(list?.state?.notices ?? [], id: \.self) { notice in
        divider
        Text(notice)
          .rycoFont(.label, leading: .snug)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, .ryco.x3)
          .padding(.vertical, .ryco.x2)
      }
      if let cache = list?.state?.cache, let onContext {
        divider
        cacheRow(cache)
          // The list needs its room.
          .dynamicTypeSize(...DynamicTypeSize.accessibility1)
          .onDisappear { if opensContext { onContext() } }
      }
      if let control = choice.control(), let dial = control.dial {
        divider
        ComposerTuningDial(choice: choice, dial: dial, modelLabel: control.label) {
          reveal(control.tab)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      }
    }
    .onChange(of: topic, initial: true) {
      guard store?.topic != topic else { return }
      if store?.state != nil { shown = store }
      store = choice.core.subscribe(to: topic)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("composer.models")
  }

  private var divider: some View { Rectangle().fill(.ryco.border).frame(height: 1) }

  private func cacheRow(_ cache: ComposerCacheNote) -> some View {
    let title = Text(cache.title).rycoFont(.label).foregroundStyle(.ryco.foreground)
    let summary = Text(cache.summary).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
    return Button {
      opensContext = true
      dismiss()
    } label: {
      HStack(spacing: .ryco.x2) {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x2) {
            title.fixedSize()
            Spacer(minLength: 0)
            summary.fixedSize()
          }
          VStack(alignment: .leading, spacing: 0) {
            title
            summary
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        RycoSymbol("chevron.right", size: 9).foregroundStyle(.ryco.iconMuted)
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x1)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("composer.models.cache")
  }

  /// Opens the tab the model in use belongs to.
  private func reveal(_ tab: String) {
    query = ""
    self.tab = tab
  }

  // MARK: Tabs

  @ViewBuilder private func tabs(_ state: ComposerModelsTopic.State) -> some View {
    HStack(spacing: 0) {
      ScrollView(.horizontal) {
        HStack(spacing: 0) {
          ForEach(state.tabs, id: \.id) { candidate in
            TabButton(label: candidate.label, isSelected: state.openTab == candidate.id) {
              query = ""
              tab = candidate.id
            } icon: {
              if let provider = candidate.provider {
                RycoProviderIcon(driver: provider, size: 16)
              } else {
                RycoSymbol("star.fill", size: 13).foregroundStyle(.ryco.icon)
              }
            }
          }
        }
      }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      TabButton(label: "Add providers", isSelected: false) {
        dismiss()
        router.open(SettingsMachineProvidersRoute(environmentId: choice.environmentId))
      } icon: {
        RycoSymbol("plus", size: 13).foregroundStyle(.ryco.icon)
      }
    }
    .padding(.horizontal, .ryco.x1)
    divider
  }

  // MARK: Search

  private var search: some View {
    VStack(spacing: 0) {
      HStack(spacing: .ryco.x2) {
        RycoSymbol("magnifyingglass", size: 14).foregroundStyle(.ryco.iconSubtle)
        TextField(
          "Search models", text: $query,
          prompt: Text("Search models...").foregroundStyle(.ryco.iconSubtle)
        )
        .textFieldStyle(.plain)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foreground)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .accessibilityIdentifier("composer.models.search")
      }
      .padding(.horizontal, .ryco.x3)
      .frame(height: 40)
      divider
    }
  }

  // MARK: Models

  private func rows(_ list: TopicStore<ComposerModelsTopic>?) -> some View {
    FittingScroll {
      VStack(spacing: 1) {
        ForEach(list?.lists.rows.rows ?? []) { row in
          switch row.value.kind {
          case .model:
            ModelRow(row: row.value) {
              choice.pick(row.value.id)
            } onStar: {
              choice.toggleFavorite(row.value.id)
            }
          case .legacy: legacy(row.value)
          }
        }
        if let empty = list?.state?.emptyMessage {
          Text(empty)
            .rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
            .multilineTextAlignment(.center)
            .padding(.vertical, .ryco.x6)
        } else if list?.state?.loading ?? true {
          ProgressView().tint(.ryco.spinner).padding(.vertical, .ryco.x6)
        }
      }
      .padding(.ryco.x1)
    }
  }

  private func legacy(_ row: ComposerModelRow) -> some View {
    Button {
      if let index = expandedLegacy.firstIndex(of: row.id) {
        expandedLegacy.remove(at: index)
      } else {
        expandedLegacy.append(row.id)
      }
    } label: {
      HStack(spacing: .ryco.x2) {
        Text(row.label)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(row.detail ?? "").rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        RycoSymbol(row.expanded ? "chevron.down" : "chevron.right", size: 11)
          .foregroundStyle(.ryco.iconSubtle)
          .frame(width: .ryco.touchTarget)
      }
      .modelRow()
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: ModelRow.shape))
  }
}

private struct TabButton<Icon: View>: View {
  let label: String
  let isSelected: Bool
  let action: () -> Void
  @ViewBuilder let icon: Icon

  var body: some View {
    Button(action: action) {
      icon
        .opacity(isSelected ? 1 : 0.7)
        .padding(.horizontal, .ryco.x1_5)
        .frame(minWidth: .ryco.touchTarget)
        .frame(height: .ryco.touchTarget)
        .overlay(alignment: .bottom) {
          if isSelected {
            Capsule().fill(.ryco.primary).frame(width: 18, height: 2).padding(.bottom, .ryco.x1)
          }
        }
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect(cornerRadius: 8).inset(by: 6)))
    .accessibilityLabel(label)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier("composer.models.tab")
  }
}

private struct ModelRow: View {
  static let shape = RoundedRectangle(cornerRadius: 6)

  let row: ComposerModelRow
  let onPick: () -> Void
  let onStar: () -> Void

  var body: some View {
    let isDisabled = row.disabledReason != nil
    HStack(spacing: 0) {
      Button(action: onPick) {
        HStack(spacing: .ryco.x2) {
          if let provider = row.provider { RycoProviderIcon(driver: provider, size: 16) }
          VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: .ryco.x1_5) {
              Text(row.label).rycoFont(.label, row.active ? .medium : .regular)
                .foregroundStyle(.ryco.foreground)
              if let detail = row.detail {
                Text(detail).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
              }
            }
            .lineLimit(1)
            if let reason = row.disabledReason {
              Text(reason).rycoFont(.micro).foregroundStyle(.ryco.foregroundMuted)
                .multilineTextAlignment(.leading)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .opacity(isDisabled ? 0.45 : 1)
        .modelRow()
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .disabled(isDisabled)
      .accessibilityAddTraits(row.active ? .isSelected : [])
      .accessibilityIdentifier("composer.models.row")
      Button(action: onStar) {
        RycoSymbol(row.favorite ? "star.fill" : "star", size: 13)
          .foregroundStyle(row.favorite ? Color.ryco.warning : .ryco.iconSubtle)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
          .contentShape(.rect)
      }
      .buttonStyle(.rycoPress(opacity: 0.6))
      .accessibilityLabel(
        row.favorite ? "Remove \(row.label) from favorites" : "Add \(row.label) to favorites")
    }
    .background(row.active ? Color.ryco.subtleStrong : .clear, in: Self.shape)
  }
}

extension View {
  fileprivate func modelRow() -> some View {
    padding(.leading, .ryco.x2)
      .padding(.vertical, .ryco.x1)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
  }
}

/// As tall as its content, up to the height it is offered.
private struct FittingScroll<Content: View>: View {
  @State private var height: CGFloat?
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView {
      content.onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(idealHeight: height, maxHeight: height)
  }
}
