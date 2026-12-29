import RycoDesign
import SwiftUI

/// In place of the picture, or over the last one while it is `busy`.
struct RemoteCover: View {
  let busy: Bool
  let title: String
  let detail: String?
  var actionLabel: String?
  var action: () -> Void = {}

  var body: some View {
    if detail == nil, actionLabel == nil {
      HStack(spacing: .ryco.x2_5) {
        if busy { ProgressView().tint(.ryco.spinner) }
        Text(title).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
      }
      .multilineTextAlignment(.center)
      .padding(.horizontal, .ryco.x5)
      .padding(.vertical, .ryco.x3)
      .rycoGlass(radius: .panel)
      .padding(.ryco.x6)
      // A touch goes to the picture: that is how a paused one goes on.
      .allowsHitTesting(false)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("remote.cover")
    } else {
      ScrollView {
        RycoEmptyState(
          title, detail: detail ?? "", variant: .plain, actionTitle: actionLabel, action: action
        )
        .containerRelativeFrame(.vertical, alignment: .center) { height, _ in height }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(.ryco.screen)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("remote.cover")
    }
  }
}

/// Over the keyboard while the reader types into a remote screen: where the letters go, and the
/// keys a phone's keyboard lacks.
struct RemoteTypingBar: View {
  let screen: RemoteScreen
  let explanation: String
  let tabLabel: String
  let doneLabel: String
  let type: (RemoteTyping) -> Void

  var body: some View {
    HStack(spacing: .ryco.x2) {
      Text(explanation)
        .rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(2)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
      // The system's button reads the pasteboard only when it is tapped, and without a question.
      PasteButton(payloadType: String.self) { texts in
        let text = texts.joined()
        Task { @MainActor in if !text.isEmpty { type(.text(text)) } }
      }
      .labelStyle(.iconOnly)
      .buttonBorderShape(.capsule)
      .tint(.ryco.foreground)
      .accessibilityIdentifier("remote.paste")
      Button { type(.tab) } label: {
        RycoSymbol("arrow.right.to.line", size: 18)
          .foregroundStyle(.ryco.icon)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
      }
      .buttonStyle(.rycoPress(in: .circle))
      .accessibilityLabel(tabLabel)
      .accessibilityIdentifier("remote.tab")
      Button(doneLabel) { screen.isTyping = false }
        .buttonStyle(.rycoPrimary(.compact))
        .accessibilityIdentifier("remote.done")
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x1)
    .frame(minHeight: 60)
    .background(.ryco.screen)
    .overlay(alignment: .top) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .onGeometryChange(for: CGFloat.self, of: \.size.height) { screen.typingBarHeight = $0 }
  }
}

/// A control under a remote screen: a symbol, with its name under it where that helps.
struct RemoteControl: View {
  let label: String
  let symbol: String
  var showsLabel = true
  var isActive = false
  let action: () -> Void

  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      VStack(spacing: .ryco.x1) {
        RycoSymbol(symbol, size: 20)
        if showsLabel {
          Text(label).rycoFont(.caption, .medium).lineLimit(1).minimumScaleFactor(0.7)
        }
      }
      .foregroundStyle(isActive ? .ryco.accentStrong : .ryco.foreground)
      .frame(maxWidth: .infinity, minHeight: showsLabel ? 56 : 48)
      .opacity(isEnabled ? 1 : 0.35)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
  }
}
