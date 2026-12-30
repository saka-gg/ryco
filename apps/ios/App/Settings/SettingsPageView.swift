import RycoDesign
import RycoRuntime
import SwiftUI

/// Any page of settings. The core lists its rows and says what each does; this draws them, asks
/// what a row wants asked first, and opens what it leads to.
struct SettingsPageView: View {
  let topic: SettingsPageTopic
  /// The page did its job, which closes a sheet.
  var onDone: () -> Void = {}
  /// Closes the sheet the page is in; nil where there is nothing to close.
  var onClose: (() -> Void)?

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var sheet: SettingsSheet?
  @State private var question: Question?
  @State private var query = ""
  @State private var form = PageForm()
  @State private var asksToLeave: Leaving?
  /// Why the form was not saved.
  @State private var refusal: String?
  /// Counts the saves that were turned down, to be felt.
  @State private var refusals = 0

  private struct Leaving {
    let words: SettingsLeaving
    /// Where a link leads that would close this sheet.
    var goOn: Stage.Leave = {}
  }

  private struct Question {
    let words: SettingsConfirmation
    let row: String
    let change: SettingsChange
    let cancelLabel: String
    let failureTitle: String
  }

  init(_ page: SettingsPageId) {
    topic = SettingsPageTopic(page: page, environmentId: nil, projectId: nil)
  }

  /// A page of one machine's settings.
  init(
    _ page: SettingsPageId, of environmentId: String, instanceId: String? = nil,
    onDone: @escaping () -> Void = {}
  ) {
    topic = SettingsPageTopic(
      page: page, environmentId: environmentId, projectId: nil, instanceId: instanceId)
    self.onDone = onDone
  }

  /// A page in a sheet. It asks before it is closed with something in it that is not saved.
  init(_ topic: SettingsPageTopic, close: @escaping () -> Void) {
    self.topic = topic
    onDone = close
    onClose = close
  }

  var body: some View {
    TopicReader(topic) { store, state in
      Group {
        if let loading = state.loading {
          RycoLoadingScreen(loading)
        } else {
          list(store.lists.sections.rows, state)
            .modifier(PullToRefresh(isOffered: state.canRefresh) { await refresh(state) })
        }
      }
      .navigationTitle(state.title)
      .toolbar {
        if let action = state.action {
          ToolbarItem(placement: .confirmationAction) { save(action) }
        }
      }
      .interactiveDismissDisabled(state.leaving != nil || state.action?.isBusy == true)
      .background { form.follow(state) }
    }
    .toolbar {
      if let onClose {
        RycoDismissButton {
          // What is being saved can no longer be taken back.
          if form.isBusy { return }
          if let words = form.leaving {
            asksToLeave = Leaving(words: words)
          } else {
            onClose()
          }
        }
      }
    }
    .onAppear { answerLinks() }
    .onDisappear { if onClose != nil { stage.asksBeforeClosing = nil } }
    .rycoAlert(
      asksToLeave?.words.title ?? "",
      isPresented: Binding {
        asksToLeave != nil
      } set: {
        if !$0 { asksToLeave = nil }
      },
      presenting: asksToLeave
    ) { leaving in
      Button(leaving.words.stayLabel, role: .cancel) {}
      Button(leaving.words.leaveLabel, role: .destructive) {
        onClose?()
        leaving.goOn()
      }
    } message: { leaving in
      Text(leaving.words.message)
    }
    // The core names the page in the chosen language. The route's English name would show before.
    .navigationTitle("")
    .sheet(item: $sheet) { SettingsSheetView(sheet: $0, page: topic, onDone: onDone) }
    .rycoAlert(
      question?.words.title ?? "",
      isPresented: Binding {
        question != nil
      } set: {
        if !$0 { question = nil }
      },
      presenting: question
    ) { question in
      Button(question.words.confirmLabel, role: .destructive) {
        run(question.change, on: question.row, orSay: question.failureTitle)
      }
      Button(question.cancelLabel, role: .cancel) {}
    } message: { question in
      Text(question.words.message)
    }
  }

  private func list(
    _ sections: [KeyedRow<SettingsSection>], _ state: SettingsPageTopic.State
  ) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x6) {
        if let prompt = state.searchPlaceholder {
          RycoSearchField(prompt, text: $query)
            .accessibilityIdentifier("settings.search")
            .onChange(of: query) {
              core.send(
                SettingsSearchCommand(
                  page: topic.page, environmentId: topic.environmentId, projectId: topic.projectId,
                  instanceId: topic.instanceId, itemId: topic.itemId, text: query))
            }
        }
        if let intro = state.intro { note(intro, .footnote) }
        ForEach(sections) { section in
          let hasSymbols = section.value.rows.allSatisfy { $0.symbol != nil }
          RycoListSection(
            section.value.title, footer: section.value.footer, hasSymbols: hasSymbols
          ) {
            ForEach(section.value.rows, id: \.id) { row in
              SettingsRowView(
                row: row, open: { open($0) },
                prompt: { control in prompt(control, of: row, state) }
              ) { change in ask(change, on: row, state) }
                .accessibilityIdentifier("settings.\(row.id)")
            }
          }
        }
        if let footer = state.footer { note(footer, .caption) }
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.interactively)
    .disabled(state.action?.isBusy == true)
    // Before the inset, which would be called the same.
    .accessibilityIdentifier("settings.page.\(topic.page.rawValue)")
    .safeAreaInset(edge: .top, spacing: 0) {
      if let refusal {
        RycoErrorBanner(refusal)
          .padding(.ryco.x4)
          .background(Color.ryco.screen)
          .accessibilityIdentifier("settings.refusal")
      }
    }
    .sensoryFeedback(.error, trigger: refusals)
  }

  private func note(_ text: String, _ style: RycoTextStyle) -> some View {
    Text(text)
      .rycoFont(style)
      .foregroundStyle(.ryco.foregroundMuted)
      .padding(.horizontal, .ryco.x2)
  }

  @ViewBuilder private func save(_ action: SettingsPageAction) -> some View {
    if action.isBusy {
      ProgressView().tint(.ryco.spinner)
    } else {
      Button {
        save()
      } label: {
        RycoBarLabel(action.label)
      }
      .disabled(!action.isEnabled)
      .accessibilityIdentifier("settings.action")
    }
  }

  // MARK: Actions

  /// A link or a notification leads elsewhere, which closes this sheet. The router does not know
  /// it, as the page under it opened it.
  private func answerLinks() {
    guard let onClose else { return }
    // The bindings alone: the view holds the stage, which would hold the view.
    let (form, sheet, question) = (form, $sheet, $asksToLeave)
    stage.asksBeforeClosing = { goOn in
      if form.isBusy { return }
      // Above the question nobody would see it.
      sheet.wrappedValue = nil
      if let words = form.leaving {
        question.wrappedValue = Leaving(words: words, goOn: goOn)
      } else {
        onClose()
        goOn()
      }
    }
  }

  private func save() {
    refusal = nil
    Task {
      do throws(CommandError<SettingsChangeCommand.Failure>) {
        let result = try await core.run(command("action", .tap(.init())))
        if result.isDone { onDone() }
      } catch {
        refusal = error.message
        refusals += 1
        AccessibilityNotification.Announcement(error.message).post()
      }
    }
  }

  private func command(_ row: String, _ change: SettingsChange) -> SettingsChangeCommand {
    SettingsChangeCommand(
      page: topic.page, environmentId: topic.environmentId, projectId: topic.projectId,
      instanceId: topic.instanceId, itemId: topic.itemId, row: row, change: change)
  }

  private func ask(
    _ change: SettingsChange, on row: SettingsRow, _ state: SettingsPageTopic.State
  ) {
    if let words = row.confirm {
      question = Question(
        words: words, row: row.id, change: change, cancelLabel: state.cancelLabel,
        failureTitle: state.changeFailed)
    } else {
      run(change, on: row.id, orSay: state.changeFailed)
    }
  }

  private func run(_ change: SettingsChange, on row: String, orSay failureTitle: String) {
    Task {
      // What it says may be put right by now.
      refusal = nil
      let result = await core.attempt(command(row, change), orSay: failureTitle)
      if result?.isDone == true { onDone() }
    }
  }

  private func prompt(
    _ control: SettingsControlPrompt, of row: SettingsRow, _ state: SettingsPageTopic.State
  ) {
    sheet = .prompt(
      SettingsPrompt(row: row, control: control, cancelLabel: state.cancelLabel))
  }

  private func refresh(_ state: SettingsPageTopic.State) async {
    _ = await core.attempt(
      SettingsRefreshCommand(
        page: topic.page, environmentId: topic.environmentId, projectId: topic.projectId,
        instanceId: topic.instanceId, itemId: topic.itemId),
      orSay: state.changeFailed)
  }

  private func open(_ target: SettingsTarget) {
    switch target {
    case .route(let target): router.open(target.route.destination)
    case .sheet(let page):
      sheet = .page(
        SettingsPageTopic(
          page: page.page, environmentId: page.environmentId, projectId: page.projectId,
          instanceId: page.instanceId, itemId: page.itemId))
    case .signIn(let account):
      sheet = .signIn(
        SettingsSignInTopic(environmentId: account.environmentId, instanceId: account.instanceId))
    case .provider(let provider):
      router.open(
        SettingsMachineProviderRoute(
          environmentId: provider.environmentId, instanceId: provider.instanceId))
    case .usagePrices(let machine):
      router.open(SettingsMachineUsagePricesRoute(environmentId: machine.environmentId))
    case .web(let page):
      if let url = URL(string: page.url), url.scheme == "https" { UIApplication.shared.open(url) }
    case .systemNotifications:
      if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
        UIApplication.shared.open(url)
      }
    }
  }
}

extension SettingsRouteId {
  @MainActor fileprivate var destination: any AppRoute {
    switch self {
    case .hub: SettingsAccountRoute()
    case .machines: SettingsMachinesRoute()
    case .appearance: SettingsAppearanceRoute()
    case .notifications: SettingsNotificationsRoute()
    case .inbox: SettingsInboxRoute()
    case .providerAccounts: SettingsProviderAccountsRoute()
    case .workspace: SettingsWorkspaceRoute()
    case .archived: SettingsArchivedRoute()
    case .storage: SettingsClientStorageRoute()
    case .diagnostics: SettingsDiagnosticsRoute()
    case .about: SettingsAboutRoute()
    case .licenses: SettingsOpenSourceLicensesRoute()
    case .automations: ScheduledRoute()
    }
  }
}

/// What a form last said about being left, for the button that closes it: that one also stands
/// there while the page loads or failed, and only reads this when it is tapped.
@MainActor private final class PageForm {
  private(set) var leaving: SettingsLeaving?
  private(set) var isBusy = false

  func follow(_ state: SettingsPageTopic.State) -> EmptyView {
    isBusy = state.action?.isBusy == true
    leaving = state.leaving
    return EmptyView()
  }
}

/// Only a page that says so can be pulled down.
private struct PullToRefresh: ViewModifier {
  let isOffered: Bool
  let refresh: () async -> Void

  func body(content: Content) -> some View {
    if isOffered {
      content.refreshable { await refresh() }
    } else {
      content
    }
  }
}

private enum SettingsSheet: Identifiable {
  case prompt(SettingsPrompt)
  case page(SettingsPageTopic)
  case signIn(SettingsSignInTopic)

  var id: AnyHashable {
    switch self {
    case .prompt(let prompt): prompt.row.id
    case .page(let topic): topic
    case .signIn(let topic): topic
    }
  }
}

private struct SettingsSheetView: View {
  let sheet: SettingsSheet
  /// The page it was opened from, and what that does once a prompt did its job.
  let page: SettingsPageTopic
  let onDone: () -> Void

  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Group {
        switch sheet {
        case .prompt(let prompt):
          SettingsPromptView(page: page, prompt: prompt, onDone: onDone)
        case .page(let topic):
          SettingsPageView(topic) { dismiss() }
        case .signIn(let topic):
          ProviderSignInView(topic: topic)
            // The sign-in goes on without the sheet.
            .toolbar { RycoDismissButton(.done) { dismiss() } }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .screenBackground()
    }
  }
}
