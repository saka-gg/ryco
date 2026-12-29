import RycoDesign
import RycoRuntime
import SwiftUI

/// A page of the machine's own browser, live: a preview of what a chat builds, or the tab its agent
/// handed over. What the reader does here happens on the machine; a password they type goes into
/// that page, and this app only passes the keys on.
struct BrowserPageScreen: View {
  let environmentId: String
  let threadId: String
  let url: String?
  let tabId: String?

  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    RemoteScreenStage(environmentId: environmentId, threadId: threadId) { screen in
      TopicReader(
        BrowserPageTopic(
          environmentId: environmentId, threadId: threadId, streamId: screen.streamId, url: url,
          tabId: tabId)
      ) { _, state in
        BrowserPage(screen: screen, state: state)
          // The app switcher shows neither the page nor what it is called.
          .navigationTitle(scenePhase == .active ? state.title : "")
      }
    }
    .navigationTitle("")
  }
}

private struct BrowserPage: View {
  let screen: RemoteScreen
  let state: BrowserPageTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var address = ""
  @State private var addressCheck = CommandRunner()
  /// What the reader sent last; it stays in the field while it is wrong.
  @State private var sentAddress: String?
  @State private var viewport = CGSize.zero
  @FocusState private var isAddressFocused: Bool

  private var isTyping: Bool { screen.isTyping && canType }
  private var canType: Bool { state.canAct && state.hasPage }

  var body: some View {
    VStack(spacing: 0) {
      if !state.isHandoff { navigation }
      if let banner = state.banner { notice(banner) }
      page
      controls
    }
    .ignoresSafeArea(.keyboard)
    .overlay(alignment: .bottom) {
      if isTyping {
        RemoteTypingBar(
          screen: screen, explanation: state.labels.typing, tabLabel: state.labels.tab,
          doneLabel: state.labels.done, type: type)
      }
    }
    .onChange(of: state.address, initial: true) {
      if !isAddressFocused { address = state.address }
    }
    .onChange(of: state.tabId) {
      // What was typed for one tab is not meant for the next.
      screen.isTyping = false
      isAddressFocused = false
      address = state.address
    }
    .onChange(of: isAddressFocused) {
      if isAddressFocused {
        screen.isTyping = false
      } else if address != sentAddress {
        address = state.address
      }
    }
    .modifier(
      PageDialog(dialog: state.dialog) { id, accept, text in
        core.send(
          BrowserAnswerDialogCommand(
            streamId: screen.streamId, id: id, accept: accept, promptText: text))
      })
  }

  // MARK: Address and tabs

  private var navigation: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      TextField(
        state.labels.address, text: $address,
        prompt: Text(state.labels.addressPlaceholder).foregroundStyle(.ryco.placeholder)
      )
      .textFieldStyle(.plain)
      .rycoFont(.footnote)
      .foregroundStyle(.ryco.foreground)
      .keyboardType(.URL)
      .textContentType(.URL)
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .submitLabel(.go)
      .focused($isAddressFocused)
      .onSubmit(openAddress)
      .padding(.horizontal, .ryco.x3_5)
      .frame(minHeight: .ryco.touchTarget)
      .rycoSurface(.ryco.input, border: .ryco.inputBorder, in: .capsule)
      .padding(.horizontal, .ryco.listInset)
      .disabled(!state.canAct)
      .accessibilityLabel(state.labels.address)
      .accessibilityIdentifier("browser.address")
      if let error = addressCheck.error, address == sentAddress {
        RycoErrorBanner(error).padding(.horizontal, .ryco.listInset)
          .accessibilityIdentifier("browser.address.error")
      }
      if !state.tabs.isEmpty { tabs }
    }
    .padding(.vertical, .ryco.x2)
    .overlay(alignment: .bottom) {
      if state.loading { RycoLoadingStrip().accessibilityHidden(true) }
    }
  }

  private var tabs: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal) {
        HStack(spacing: .ryco.x2) {
          ForEach(state.tabs, id: \.id) { tab in TabChip(tab: tab, select: select, close: close) }
        }
        .padding(.horizontal, .ryco.listInset)
      }
      .scrollIndicators(.hidden)
      .disabled(!state.canAct)
      .onChange(of: state.tabs.first(where: \.selected)?.id, initial: true) { _, selected in
        if let selected { reader.scrollTo(selected) }
      }
    }
  }

  private func openAddress() {
    sentAddress = address
    addressCheck.run(
      BrowserOpenAddressCommand(
        streamId: screen.streamId, tabId: state.tabId, text: address), on: core)
  }

  private func select(_ tab: BrowserTab) {
    core.send(BrowserSelectTabCommand(streamId: screen.streamId, tabId: tab.id))
  }

  private func close(_ tab: BrowserTab) {
    core.send(BrowserCloseTabCommand(streamId: screen.streamId, tabId: tab.id))
  }

  // MARK: Page

  private func notice(_ banner: BrowserPageBanner) -> some View {
    Group {
      if banner.failed {
        RycoErrorBanner(banner.text)
      } else {
        Text(banner.text).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x2)
    .accessibilityIdentifier("browser.banner")
  }

  private var page: some View {
    RemoteCanvas(
      screen: screen, style: .page, subject: state.tabId, canDrive: canType,
      label: state.pageLabel, keyboardLabel: state.labels.keyboard,
      hint: state.canAct ? state.labels.hint : nil,
      identifier: "browser.page", onTouch: touch, onType: type
    )
    .background(.ryco.subtle)
    .overlay {
      if let cover = state.cover {
        RemoteCover(
          busy: cover.busy, title: cover.title, detail: cover.detail,
          actionLabel: cover.action?.label
        ) {
          switch cover.action?.id {
          case .reload: act(.reload)
          case .leave: router.close(.threadBrowser)
          case nil: break
          }
        }
      }
    }
    // The page is as large as its place here, so that a phone sees the phone layout.
    .onGeometryChange(for: CGSize.self, of: \.size) { size in
      guard size != viewport, size.width > 0, size.height > 0 else { return }
      viewport = size
      core.send(
        BrowserSetViewportCommand(
          streamId: screen.streamId, width: size.width, height: size.height))
    }
  }

  private var controls: some View {
    HStack(spacing: 0) {
      if !state.isHandoff {
        control(state.labels.back, "chevron.backward", "browser.back") { act(.back) }
          .disabled(!canType || !state.canGoBack)
        control(state.labels.forward, "chevron.forward", "browser.forward") { act(.forward) }
          .disabled(!canType || !state.canGoForward)
      }
      control(
        state.loading ? state.labels.stop : state.labels.reload,
        state.loading ? "xmark" : "arrow.clockwise", "browser.reload"
      ) { act(state.loading ? .stop : .reload) }
      .disabled(!canType)
      if screen.isZoomed {
        control(
          state.labels.fit, "arrow.down.right.and.arrow.up.left", "browser.fit"
        ) { screen.fit() }
      }
      RemoteControl(
        label: state.labels.keyboard, symbol: "keyboard", showsLabel: false, isActive: isTyping
      ) { screen.isTyping.toggle() }
      .disabled(!canType)
      .accessibilityIdentifier("browser.keyboard")
    }
    .padding(.horizontal, .ryco.x2)
    .background(.ryco.screen)
    .overlay(alignment: .top) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
  }

  private func control(
    _ label: String, _ symbol: String, _ identifier: String, action: @escaping () -> Void
  ) -> some View {
    RemoteControl(label: label, symbol: symbol, showsLabel: false, action: action)
      .accessibilityIdentifier(identifier)
  }

  // MARK: Input

  private func act(_ action: BrowserPageAction) {
    core.send(BrowserActCommand(streamId: screen.streamId, action: action))
  }

  private func touch(_ touch: RemoteTouch) {
    let streamId = screen.streamId
    switch touch {
    case .tap(let at):
      isAddressFocused = false
      core.send(BrowserTapCommand(streamId: streamId, x: at.x, y: at.y))
    case .scroll(let at, let by):
      core.send(
        BrowserScrollCommand(streamId: streamId, x: at.x, y: at.y, dx: by.dx, dy: by.dy))
    case .down, .move, .up, .cancel: break
    }
  }

  private func type(_ input: RemoteTyping) {
    let streamId = screen.streamId
    switch input {
    case .text(let text): core.send(BrowserTypeCommand(streamId: streamId, text: text))
    case .backspace: core.send(BrowserKeyCommand(streamId: streamId, key: .backspace))
    case .return: core.send(BrowserKeyCommand(streamId: streamId, key: .return))
    case .tab: core.send(BrowserKeyCommand(streamId: streamId, key: .tab))
    }
  }
}

private struct TabChip: View {
  let tab: BrowserTab
  let select: (BrowserTab) -> Void
  let close: (BrowserTab) -> Void

  var body: some View {
    HStack(spacing: 0) {
      Button { select(tab) } label: {
        Text(tab.label).rycoFont(.label, tab.selected ? .bold : .medium)
          .foregroundStyle(tab.selected ? .ryco.foreground : .ryco.foregroundMuted)
          .lineLimit(1)
          .frame(maxWidth: 180, minHeight: .ryco.touchTarget)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.leading, .ryco.x3_5)
          .contentShape(.rect)
      }
      .accessibilityAddTraits(tab.selected ? .isSelected : [])
      .accessibilityIdentifier("browser.tab.\(tab.id)")
      Button { close(tab) } label: {
        RycoSymbol("xmark", size: 11, weight: .semibold).foregroundStyle(.ryco.iconMuted)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
          .contentShape(.rect)
      }
      .accessibilityLabel(tab.closeLabel)
      .accessibilityIdentifier("browser.close.\(tab.id)")
    }
    .buttonStyle(.rycoPress(in: .rect))
    .background(tab.selected ? .ryco.card : .clear, in: .capsule)
    .overlay { Capsule().strokeBorder(.ryco.border) }
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    .id(tab.id)
  }
}

/// What the page asks: an alert, a question or a prompt of its own. The title says that it is the
/// page, and not this app.
private struct PageDialog: ViewModifier {
  let dialog: BrowserPageDialog?
  let answer: (Int, Bool, String?) -> Void

  @Environment(\.scenePhase) private var scenePhase
  @State private var typedFor: Int?
  @State private var shown: BrowserPageDialog?
  @State private var text = ""

  func body(content: Content) -> some View {
    content
      .rycoAlert(
        shown?.title ?? "",
        isPresented: Binding {
          shown != nil
        } set: {
          if !$0 { shown = nil }
        }, presenting: shown
      ) { dialog in
        if dialog.promptText != nil {
          TextField(dialog.message, text: $text).autocorrectionDisabled()
        }
        Button(dialog.acceptLabel) { answer(dialog.id, true, dialog.promptText == nil ? nil : text) }
        if let dismiss = dialog.dismissLabel {
          Button(dismiss, role: .cancel) { answer(dialog.id, false, nil) }
        }
      } message: { dialog in
        Text(dialog.message)
      }
      // Away while the app is, so that the app switcher does not show what the page says.
      .task(id: scenePhase == .active ? dialog?.id : nil) {
        shown = nil
        guard scenePhase == .active, let dialog else { return }
        if typedFor != dialog.id { text = dialog.promptText ?? "" }
        typedFor = dialog.id
        // The last one has to be gone from the screen before iOS shows another.
        guard (try? await Task.sleep(for: .milliseconds(450))) != nil else { return }
        shown = dialog
      }
  }
}
