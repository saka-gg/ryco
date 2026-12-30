import RycoDesign
import RycoRuntime
import RycoTerminal
import SwiftUI

/// The terminals of a chat's folder, one at a time.
struct TerminalScreen: View {
  let environmentId: String
  let threadId: String
  var terminalId: String?

  @Environment(RycoCore.self) private var core
  @State private var model: TerminalModel?

  var body: some View {
    ZStack {
      if let model {
        TerminalContent(model: model, core: core)
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .navigationBarTitleDisplayMode(.inline)
    // Not in the state's initial value: that would subscribe with every new copy of this view.
    .onAppear { model = model ?? TerminalModel(core: core, route: self) }
  }
}

private struct TerminalContent: View {
  let model: TerminalModel

  @State private var actions: ThreadActions
  @State private var requests: TopicStore<ThreadRequestsTopic>
  @State private var showsList = false
  @State private var closing: TerminalClosing?
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(model: TerminalModel, core: RycoCore) {
    self.model = model
    let topic = model.store.topic
    _actions = State(
      initialValue: ThreadActions(
        core: core, environmentId: topic.environmentId, threadId: topic.threadId))
    _requests = State(
      initialValue: core.subscribe(
        to: ThreadRequestsTopic(environmentId: topic.environmentId, threadId: topic.threadId)))
  }

  var body: some View {
    switch model.store.status {
    case .loading: ProgressView().tint(.ryco.spinner)
    case .failed(let error): TopicFailureView(error: error, store: model.store)
    case .showing(let state, _):
      content(state)
        .navigationTitle(state.title)
        .toolbar { toolbar(state) }
        .topicFailureBanner(model.store)
        .sheet(isPresented: $showsList) { TerminalList(model: model) }
        .terminalClosing($closing, state.labels) { model.close($0.terminalId, deletingOutput: $0.deletes) }
        .pasteQuestion(model, state.labels)
        .environment(actions)
        // An alert is over the cover, and this one shows what is on the clipboard.
        .onChange(of: scenePhase != .active && model.paste != nil) {
          if $1 { model.paste = nil }
        }
    }
  }

  private func content(_ state: TerminalScreenTopic.State) -> some View {
    VStack(spacing: 0) {
      if let action = handOff(state) {
        TerminalHandOff(action: action, isSmall: model.isKeyboardShown)
      }
      banners(state)
      ZStack {
        TerminalSurface(view: model.screen)
          .opacity(state.placeholder == nil ? 1 : 0)
          .accessibilityHidden(state.placeholder != nil)
        if let placeholder = state.placeholder {
          RycoEmptyState(
            placeholder.title, detail: placeholder.detail, variant: .plain,
            actionTitle: placeholder.start
          ) { model.run(TerminalStartCommand.init) }
          .frame(maxHeight: .infinity)
          .background(.ryco.screen)
          .accessibilityIdentifier("terminal.placeholder")
        } else if let loading = state.loading {
          TerminalLoading(text: loading)
        }
      }
      .overlay(alignment: .bottomTrailing) { toEnd(state) }
      .background(Color(terminalHex: state.colors.background))
      .clipped()
      if state.terminalId != nil, state.placeholder == nil {
        TerminalKeyBar(model: model, state: state)
      }
    }
    .overlay { if isCovered(state) { cover(state) } }
  }

  /// Nothing of a shell is left in the pictures the system keeps of apps, and a password's prompt
  /// not in the ones it only shows.
  private func isCovered(_ state: TerminalScreenTopic.State) -> Bool {
    scenePhase == .background || scenePhase == .inactive && state.secretInput
  }

  private func cover(_ state: TerminalScreenTopic.State) -> some View {
    VStack(spacing: .ryco.x3) {
      RycoSymbol("eye.slash", size: 28).foregroundStyle(.ryco.iconMuted)
      Text(state.labels.covered).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        .multilineTextAlignment(.center)
    }
    .padding(.ryco.x6)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(.ryco.screen)
    .accessibilityIdentifier("terminal.cover")
  }

  private func handOff(_ state: TerminalScreenTopic.State) -> ThreadUserAction? {
    guard state.handedOver else { return nil }
    return requests.lists.userActions.rows.map(\.value).last {
      $0.show?.terminalId == state.terminalId
    }
  }

  @ViewBuilder private func banners(_ state: TerminalScreenTopic.State) -> some View {
    let labels = state.labels
    if state.failure != nil || state.notice != nil {
      VStack(spacing: .ryco.x2) {
        if let failure = state.failure {
          RycoNotice(failure.detail, title: failure.title, tone: .danger) {
            Button(labels.reload) { model.run(TerminalReloadCommand.init) }
              .buttonStyle(.rycoNotice(isPrimary: true))
            Button(labels.dismiss) { model.run(TerminalDismissFailureCommand.init) }
              .buttonStyle(.rycoNotice())
          }
          .accessibilityIdentifier("terminal.failure")
        }
        if let notice = state.notice {
          RycoNotice(notice.text, tone: .info) {
            if let restart = notice.restart, state.canChange {
              Button(restart) { model.run(TerminalRestartCommand.init) }
                .buttonStyle(.rycoNotice(isPrimary: true))
            }
          }
          .accessibilityIdentifier("terminal.notice")
        }
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2)
    }
  }

  @ViewBuilder private func toEnd(_ state: TerminalScreenTopic.State) -> some View {
    if !model.isFollowing, state.placeholder == nil {
      Button { model.screen.scrollToEnd() } label: {
        RycoSymbol("arrow.down.to.line", size: 17, weight: .medium)
          .foregroundStyle(.ryco.icon)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
          .rycoGlass(in: .circle)
          .contentShape(.circle)
      }
      .buttonStyle(.rycoPress)
      .padding(.ryco.x3)
      .transition(.opacity)
      .accessibilityLabel(state.labels.toEnd)
      .accessibilityIdentifier("terminal.to-end")
    }
  }

  // MARK: The bar

  @ToolbarContentBuilder private func toolbar(
    _ state: TerminalScreenTopic.State
  ) -> some ToolbarContent {
    ToolbarItemGroup(placement: .topBarTrailing) {
      if !model.store.lists.terminals.rows.isEmpty {
        Button { showsList = true } label: {
          RycoSymbol("square.stack", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        }
        .accessibilityLabel(state.labels.list)
        .accessibilityIdentifier("terminal.list")
        RycoMenu(menuActions(state)) { choose($0, state) } label: {
          RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
            .frame(width: 36, height: 36)
            .contentShape(.circle)
        }
        .tint(.ryco.icon)
        .accessibilityLabel(state.labels.menu)
        .accessibilityIdentifier("terminal.menu")
      }
    }
  }

  private enum MenuItem: String {
    case new, copyAll, larger, smaller, reload, clear, restart, close, delete
  }

  private func menuActions(_ state: TerminalScreenTopic.State) -> [RycoMenuAction] {
    let labels = state.labels
    func item(
      _ item: MenuItem, _ title: String, _ icon: String, isDisabled: Bool = false,
      startsGroup: Bool = false, role: RycoMenuAction.Role? = nil, subtitle: String? = nil
    ) -> RycoMenuAction {
      RycoMenuAction(
        id: item.rawValue, title: title, subtitle: subtitle, systemImage: icon, role: role,
        isDisabled: isDisabled, startsGroup: startsGroup)
    }
    return [
      item(
        .new, labels.newTerminal, "plus", isDisabled: !state.canCreate,
        subtitle: state.createHint),
      item(.copyAll, labels.copyAll, "doc.on.doc", isDisabled: !model.hasPicture),
      item(
        .larger, labels.largerText, "textformat.size.larger",
        isDisabled: state.fontSize >= state.maxFontSize, startsGroup: true),
      item(
        .smaller, labels.smallerText, "textformat.size.smaller",
        isDisabled: state.fontSize <= state.minFontSize),
      item(.reload, labels.reload, "arrow.clockwise", startsGroup: true),
      item(.clear, labels.clear, "eraser", isDisabled: !state.canChange),
      item(.restart, labels.restart, "arrow.counterclockwise", isDisabled: !state.canChange),
      item(
        .close, labels.close, "xmark", isDisabled: !state.canChange, startsGroup: true),
      item(
        .delete, labels.closeAndDelete, "trash", isDisabled: !state.canChange, role: .destructive),
    ]
  }

  private func choose(_ id: String, _ state: TerminalScreenTopic.State) {
    switch MenuItem(rawValue: id) {
    case .new: model.run(TerminalCreateCommand.init)
    case .copyAll: model.copyAll()
    case .larger: model.setFontSize(min(state.maxFontSize, state.fontSize + 1))
    case .smaller: model.setFontSize(max(state.minFontSize, state.fontSize - 1))
    case .reload: model.run(TerminalReloadCommand.init)
    case .clear: model.run(TerminalClearCommand.init)
    case .restart: model.run(TerminalRestartCommand.init)
    case .close, .delete:
      guard let shown = model.store.lists.terminals.rows.map(\.value).first(where: \.isShown)
      else { return }
      let deletes = id == MenuItem.delete.rawValue
      let next = TerminalClosing(shown, deletes: deletes)
      if next.question == nil {
        model.close(shown.id, deletingOutput: deletes)
      } else {
        closing = next
      }
    case nil: break
    }
  }
}

/// The view the model draws into. It is the model's, so a new body never starts a terminal over.
private struct TerminalSurface: UIViewRepresentable {
  let view: TerminalScreenView

  func makeUIView(context: Context) -> UIView {
    let container = UIView()
    view.accessibilityIdentifier = "terminal.output"
    view.fill(container)
    return container
  }
  func updateUIView(_ container: UIView, context: Context) {}
}

/// Nothing for a moment: most terminals are there by then.
private struct TerminalLoading: View {
  let text: String
  @State private var isShown = false

  var body: some View {
    VStack(spacing: .ryco.x3) {
      ProgressView().tint(.white)
      Text(text).rycoFont(.footnote).foregroundStyle(.white.opacity(0.75))
    }
    .opacity(isShown ? 1 : 0)
    .task {
      try? await Task.sleep(for: .milliseconds(400))
      isShown = true
    }
    .accessibilityElement(children: .combine)
  }
}

/// What an agent waits for. While something is typed only its name and Done are left.
private struct TerminalHandOff: View {
  let action: ThreadUserAction
  let isSmall: Bool

  @Environment(ThreadActions.self) private var actions
  @State private var height: CGFloat = 0

  var body: some View {
    if isSmall, action.outcome == nil {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: 0) {
          Text(action.title).rycoFont(.label, .medium).foregroundStyle(.ryco.accentStrong)
          Text(action.codes.first ?? action.message).rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        Button(action.sendingLabel ?? action.doneLabel) {
          actions.finishUserAction(action.id, done: true)
        }
        .buttonStyle(.rycoPrimary(.compact))
        .disabled(!action.canAnswer)
        .accessibilityIdentifier("terminal.hand-off.done")
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x1_5)
      .background(.ryco.accentBg)
    } else {
      ScrollView {
        UserActionCard(action: action)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxHeight: min(height, 360))
      .layoutPriority(1)
    }
  }
}

extension View {
  /// Several lines are not pasted unseen: a shell runs each one.
  fileprivate func pasteQuestion(_ model: TerminalModel, _ labels: TerminalLabels) -> some View {
    alert(
      model.paste?.question.title ?? "",
      isPresented: Binding(get: { model.paste != nil }, set: { if !$0 { model.paste = nil } }),
      presenting: model.paste
    ) { paste in
      Button(paste.question.confirm) { model.paste(paste.text, isConfirmed: true) }
      Button(labels.cancel, role: .cancel) {}
    } message: {
      Text($0.question.message)
    }
  }
}
