import RycoDesign
import RycoRuntime
import SwiftUI

enum ChatsHeaderMenu {
  case machines
  case projects
}

/// The top of the Chats tab: which machines it shows, search, and the project. While someone
/// searches, the field takes the whole line.
struct ChatsHeader<Extra: View>: View {
  let state: ChatsListTopic.State
  /// Nil while nobody searches.
  @Binding var query: String?
  let open: (ChatsHeaderMenu) -> Void
  /// At its end, while nobody searches.
  @ViewBuilder let extra: Extra

  @FocusState private var isTyping: Bool

  var body: some View {
    HStack(spacing: .ryco.x2_5) {
      if query == nil { controls } else { search }
    }
    .frame(height: 44)
    .padding(.horizontal, .ryco.x4)
    // It starts a little above the safe area, as the design has it.
    .padding(.top, -2)
    .background { Color.ryco.screen.ignoresSafeArea(edges: .top) }
    .overlay(alignment: .bottom) {
      LinearGradient(
        colors: [.ryco.screen, .ryco.screen.opacity(0)], startPoint: .top, endPoint: .bottom
      )
      .frame(height: 6)
      .offset(y: 6)
      .allowsHitTesting(false)
    }
  }

  @ViewBuilder private var controls: some View {
    if let control = state.machineControl {
      RycoMachineControl(
        control.title, detail: control.detail, kind: control.kind.map(RycoMachineKind.init),
        warns: control.warns
      ) { open(.machines) }
      .accessibilityLabel(control.accessibilityLabel)
      .accessibilityIdentifier("chats.machines")
    }
    Spacer(minLength: 0)
    // Without a chat there is nothing to find or to filter.
    if !state.chips.isEmpty {
      HStack(spacing: 0) {
        button(.search, isActive: false) {
          query = ""
          isTyping = true
        }
        .accessibilityLabel(state.words.search)
        .accessibilityIdentifier("chats.search")
        button(.filter, isActive: state.selectedProjectId != nil) { open(.projects) }
          .accessibilityLabel(state.projectMenu.buttonLabel)
          .accessibilityIdentifier("chats.filter-project")
      }
      .rycoGlass(in: .capsule)
    }
    extra
  }

  private func button(
    _ glyph: RycoLineGlyph, isActive: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoLineIcon(glyph, size: 21)
        .foregroundStyle(isActive ? .ryco.accentStrong : .ryco.foreground)
        // One point less on each side than the glass around both.
        .frame(width: 47, height: 42)
        .overlay(alignment: .topTrailing) {
          if isActive {
            Circle().fill(.ryco.accentStrong).frame(width: 7, height: 7).padding(9)
          }
        }
        .contentShape(RycoTouchShape(.rect))
    }
    .buttonStyle(.rycoPress(opacity: 0.6))
  }

  @ViewBuilder private var search: some View {
    RycoSearchField(
      state.words.searchPrompt, text: Binding { query ?? "" } set: { if query != nil { query = $0 } },
      look: .header, clearLabel: state.words.clearSearch
    )
    .focused($isTyping)
    .accessibilityIdentifier("chats.search.field")
    .onAppear { isTyping = true }
    Button {
      isTyping = false
      query = nil
    } label: {
      Text(state.words.cancelSearch)
        .rycoFont(size: 16, lineHeight: 20, .medium)
        .lineLimit(1)
        .fixedSize()
        .foregroundStyle(.ryco.accentStrong)
        .padding(.horizontal, 6)
        .frame(height: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.6))
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .accessibilityIdentifier("chats.search.cancel")
  }
}
