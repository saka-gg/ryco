import RycoDesign
import RycoRuntime
import SwiftUI

/// Review, approve and merge, over the end of the screen, with what the last change did above it.
struct PullRequestActionBar: View {
  let bar: PullRequestsActionBar?
  let message: PullRequestsMessage?
  let viewId: String

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(spacing: .ryco.x2) {
      if let message { messageView(message) }
      if let bar {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x1_5) { buttons(bar) }
          VStack(spacing: .ryco.x1_5) { buttons(bar) }
        }
        .padding(.ryco.x1_5)
        .rycoGlass(radius: .glass)
      }
    }
    // It floats over what is read, so it grows less than that.
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    .padding(.horizontal, .ryco.x3)
    .padding(.top, .ryco.x2)
    .padding(.bottom, bar == nil ? 0 : .ryco.x1)
  }

  @ViewBuilder private func buttons(_ bar: PullRequestsActionBar) -> some View {
    if let review = bar.review {
      button(review.label, isEnabled: review.enabled) { open(.review) }
        .accessibilityIdentifier("pullrequest.review")
    }
    if let approve = bar.approve {
      button(approve.label, isProminent: approve.prominent, isEnabled: approve.enabled) {
        core.send(PullRequestsAskCommand(viewId: viewId, about: .approve))
      }
      .opacity(approve.prominent && !approve.enabled ? 0.4 : 1)
      .accessibilityIdentifier("pullrequest.approve")
    }
    if let merge = bar.merge {
      HStack(spacing: 0) {
        button(merge.label, isProminent: true, isEnabled: merge.enabled) { open(.merge) }
          .accessibilityIdentifier("pullrequest.merge")
        if !merge.menu.isEmpty { options(merge) }
      }
      .background(.ryco.primary, in: .capsule)
      .opacity(merge.enabled ? 1 : 0.4)
    }
  }

  private func button(
    _ title: String, isProminent: Bool = false, isEnabled: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title)
        .rycoFont(.footnote, .bold)
        .lineLimit(1)
        .fixedSize()
        .foregroundStyle(isProminent ? .ryco.primaryForeground : .ryco.foreground)
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x1)
        .frame(maxWidth: .infinity, minHeight: 48)
        .background(isProminent ? .ryco.primary : .ryco.subtle, in: .capsule)
        .contentShape(.capsule)
    }
    .buttonStyle(.rycoPress)
    .disabled(!isEnabled)
    .opacity(isEnabled || isProminent ? 1 : 0.4)
  }

  private func options(_ merge: PullRequestsMergeButton) -> some View {
    Menu {
      Section(merge.menuTitle) {
        ForEach(merge.menu, id: \.id) { option in
          Toggle(
            isOn: Binding {
              option.checked
            } set: { _ in
              core.send(PullRequestsSelectMergeOptionCommand(viewId: viewId, id: option.id))
            }
          ) {
            Text(option.title)
            if let subtitle = option.subtitle { Text(subtitle) }
          }
          .disabled(option.disabled)
        }
      }
    } label: {
      RycoSymbol("chevron.down", size: 13)
        .foregroundStyle(.ryco.primaryForeground)
        .frame(width: 46, height: 48)
        .overlay(alignment: .leading) {
          Rectangle().fill(.ryco.primaryForeground.opacity(0.2)).frame(width: 1, height: 26)
        }
        .contentShape(.rect)
    }
    .disabled(!merge.enabled)
    .accessibilityLabel(merge.menuLabel)
    .accessibilityIdentifier("pullrequest.merge.options")
  }

  @ViewBuilder private func messageView(_ message: PullRequestsMessage) -> some View {
    Group {
      switch message.tone {
      // Its color lets through what scrolls below.
      case .danger: RycoErrorBanner(message.text).background(.ryco.screen, in: .ryco(.card))
      case .success, .merged:
        Text(message.text)
          .rycoFont(.label, .bold)
          .foregroundStyle(.ryco.success)
          .padding(.horizontal, .ryco.x4)
          .padding(.vertical, .ryco.x2)
          .background(.ryco.successBg, in: .capsule)
          .background(.ryco.screen, in: .capsule)
      case .neutral, .progress, .warning:
        Text(message.text)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .multilineTextAlignment(.center)
          .padding(.horizontal, .ryco.x3)
          .padding(.vertical, .ryco.x1_5)
          .background(.ryco.screen, in: .capsule)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("pullrequest.message")
    .onChange(of: message, initial: true) {
      AccessibilityNotification.Announcement(message.text).post()
    }
  }

  private func open(_ kind: PullRequestsSheetKind) {
    core.send(PullRequestsOpenSheetCommand(viewId: viewId, kind: kind, threadId: nil))
  }
}

/// How the last change ended. What went well goes by itself.
struct PassingMessage<Content: View>: View {
  let message: PullRequestsMessage?
  @ViewBuilder let content: (PullRequestsMessage?) -> Content

  @State private var passed: PullRequestsMessage?

  var body: some View {
    content(passed == message ? nil : message)
      .task(id: message) {
        passed = nil
        guard let message, message.tone == .success,
          (try? await Task.sleep(for: .seconds(4))) != nil
        else { return }
        withAnimation(.snappy(duration: 0.2)) { passed = message }
      }
  }
}
