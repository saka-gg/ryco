import RycoDesign
import RycoRuntime
import SwiftUI

/// The form for a new automation, or for a change to one. The core holds it and checks it.
struct ScheduleEditorScreen: View {
  let route: ScheduleEditorRoute
  @State private var formId = UUID().uuidString

  var body: some View {
    TopicReader(
      AutomationsEditorTopic(
        formId: formId, environmentId: route.environmentId, projectId: route.projectId,
        mode: AutomationsEditorMode(rawValue: route.mode) ?? .new,
        automationId: route.automationId)
    ) { topic, state in
      Group {
        if let form = state.form {
          AutomationForm(
            formId: formId, form: form, saveLabel: state.saveLabel,
            projects: topic.lists.projects.rows.map(\.value),
            chats: topic.lists.chats.rows.map(\.value),
            models: topic.lists.models.rows.map(\.value))
        } else if let missing = state.missing {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
        } else {
          RycoLoadingScreen(state.loading ?? "")
        }
      }
      .navigationTitle(state.title)
    }
  }
}

private struct AutomationForm: View {
  let formId: String
  let form: AutomationsForm
  let saveLabel: String
  let projects: [AutomationsChoice]
  let chats: [AutomationsChoice]
  let models: [AutomationsChoice]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  /// The person's typing; the core follows it.
  @State private var title: String
  @State private var prompt: String
  @State private var branch: String
  @FocusState private var focus: AutomationsTextField?
  @ScaledMetric(relativeTo: .subheadline) private var chipWidth: CGFloat = 44
  /// Where the person was going when the form asked; nil while it does not.
  @State private var leaving: Leaving?
  /// Counts the saves that were turned down, to be felt.
  @State private var refusals = 0

  init(
    formId: String, form: AutomationsForm, saveLabel: String, projects: [AutomationsChoice],
    chats: [AutomationsChoice], models: [AutomationsChoice]
  ) {
    self.formId = formId
    self.form = form
    self.saveLabel = saveLabel
    self.projects = projects
    self.chats = chats
    self.models = models
    _title = State(initialValue: form.title)
    _prompt = State(initialValue: form.prompt)
    _branch = State(initialValue: form.branch ?? "")
  }

  private var words: AutomationsEditorWords { form.words }

  var body: some View {
    ScrollViewReader { page in
      content.toolbar {
        ToolbarItem(placement: .confirmationAction) { saveButton(on: page) }
      }
    }
    .sensoryFeedback(.error, trigger: refusals)
    .onChange(of: isDirty, initial: true) { _, isDirty in askBeforeClosing(isDirty) }
    .rycoAlert(
      form.discard.title,
      isPresented: Binding {
        leaving != nil
      } set: {
        if !$0 { leaving = nil }
      }, presenting: leaving
    ) { leaving in
      Button(form.discard.keep, role: .cancel) {}
      Button(form.discard.confirm, role: .destructive, action: leaving.goOn)
    } message: { _ in
      Text(form.discard.message)
    }
  }

  @ViewBuilder private func saveButton(on page: ScrollViewProxy) -> some View {
    if form.isSaving {
      ProgressView().tint(.ryco.spinner)
    } else {
      Button {
        save(on: page)
      } label: {
        RycoBarLabel(saveLabel)
      }
      .disabled(!form.canSave)
      .accessibilityIdentifier("automation.form.save")
    }
  }

  private func askBeforeClosing(_ asks: Bool) {
    // The binding alone: the view holds the stage, which would hold the view.
    let question = $leaving
    if asks {
      stage.asksBeforeClosing = { question.wrappedValue = Leaving(goOn: $0) }
    } else {
      stage.asksBeforeClosing = nil
    }
  }

  /// The person's letters count before the core has them.
  private var isDirty: Bool {
    form.isDirty || title != form.title || prompt != form.prompt
      || form.branch.map { $0 != branchToSave } == true
  }

  private var branchToSave: String { branch.trimmingCharacters(in: .whitespacesAndNewlines) }

  private struct Leaving { let goOn: Stage.Leave }

  /// The top of the form, where a refusal is.
  private static let top = "top"

  private var content: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x5) {
        if let refused = form.refused {
          RycoErrorBanner(refused).accessibilityIdentifier("automation.form.refused")
        }
        what
        when
        howToRun
        Text(form.note)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x2)
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.vertical, .ryco.x4)
      .disabled(form.isSaving)
      .id(Self.top)
    }
    .scrollDismissesKeyboard(.interactively)
    .interactiveDismissDisabled(isDirty)
    .onChange(of: [form.startsAt, form.endsAt]) { focus = nil }
    .onChange(of: title) { edit(.text(.init(field: .title, text: title))) }
    .onChange(of: prompt) { edit(.text(.init(field: .prompt, text: prompt))) }
    .onChange(of: branch) { edit(.text(.init(field: .branch, text: branch))) }
    .accessibilityIdentifier("automation.form")
  }

  private var what: some View {
    RycoListSection {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        label(words.name)
        RycoTextField(words.namePlaceholder, text: $title)
          .focused($focus, equals: .title)
          .submitLabel(.next)
          .onSubmit { focus = .prompt }
          .accessibilityLabel(words.name)
          .accessibilityIdentifier("automation.form.name")
        problems(.title)
      }
      .fieldPadding()
      .id(AutomationsField.title)
      VStack(alignment: .leading, spacing: .ryco.x1) {
        label(words.prompt)
        RycoTextField(words.promptPlaceholder, text: $prompt, axis: .vertical)
          .lineLimit(3...12)
          .focused($focus, equals: .prompt)
          .accessibilityLabel(words.prompt)
          .accessibilityIdentifier("automation.form.prompt")
        problems(.prompt)
      }
      .fieldPadding()
      .id(AutomationsField.prompt)
      if form.canChangeProject {
        AutomationPicker(
          focus: $focus, title: words.project, value: form.projectLabel, choices: projects,
          searchPrompt: words.searchProjects, emptyMessage: words.noProjects
        ) {
          // Another project starts with its own default branch.
          branch = ""
          edit(.project(.init(id: $0)))
        }
        .accessibilityIdentifier("automation.form.project")
      } else {
        RycoListRow(words.project, value: form.projectLabel)
      }
    }
  }

  private var when: some View {
    RycoListSection(words.when, footer: form.webhookNote ?? form.summary) {
      RycoSegmentedControl(
        form.repeats.map { RycoChoice($0.label, value: $0.id) },
        selection: Binding {
          form.repeat
        } set: {
          edit(.repeat(.init(repeat: $0)))
        }
      )
      .padding(.ryco.x3)
      .accessibilityIdentifier("automation.form.repeat")
      if form.repeat == .webhook {
        // A webhook has no times to pick.
        Text(form.summary)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .fieldPadding()
      } else {
        times
      }
    }
  }

  @ViewBuilder private var times: some View {
    if form.repeat != .once {
      VStack(alignment: .leading, spacing: 0) {
        if form.repeat == .days { weekdays } else { interval }
        problems(.interval).padding(.horizontal, .ryco.x4).padding(.bottom, .ryco.x3)
      }
      .id(AutomationsField.interval)
    }
    VStack(alignment: .leading, spacing: .ryco.x1) {
      AutomationDatePicker(
        title: words.start, at: form.startsAt, latest: form.latest, timeZone: form.timeZone
      ) { AutomationsEditCommand(formId: formId, edit: .start(.init(at: $0))) }
      .accessibilityIdentifier("automation.form.start")
      if let note = form.zoneNote {
        Text(note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      }
      problems(.start)
    }
    .fieldPadding()
    .id(AutomationsField.start)
    if form.repeat != .once { end }
  }

  private var weekdays: some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: chipWidth), spacing: .ryco.x1)], spacing: .ryco.x1
    ) {
      ForEach(form.weekdays, id: \.day) { weekday in
        Button {
          edit(.weekday(.init(day: weekday.day)))
        } label: {
          Text(weekday.label)
            .rycoFont(.footnote, .medium)
            .lineLimit(1)
            .foregroundStyle(weekday.isOn ? .ryco.primaryForeground : .ryco.foreground)
            .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
            .background(weekday.isOn ? .ryco.primary : .ryco.subtle, in: .capsule)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress())
        .accessibilityLabel(weekday.name)
        .accessibilityAddTraits(weekday.isOn ? .isSelected : [])
        .accessibilityIdentifier("automation.form.day.\(weekday.day)")
      }
    }
    .padding(.ryco.x3)
    .sensoryFeedback(.selection, trigger: form.weekdays.map(\.isOn))
  }

  private var interval: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: .ryco.x3) {
          label(words.every)
          Spacer(minLength: .ryco.x2)
          stepper
        }
        VStack(alignment: .leading, spacing: .ryco.x2) {
          label(words.every)
          stepper
        }
      }
      RycoSegmentedControl(
        form.interval.units.map { RycoChoice($0.label, value: $0.id) },
        selection: Binding {
          form.interval.unit
        } set: {
          edit(.unit(.init(unit: $0)))
        }
      )
      .accessibilityIdentifier("automation.form.unit")
    }
    .fieldPadding()
  }

  private var stepper: some View {
    RycoValueStepper(
      form.interval.value, decreaseLabel: words.shorter, increaseLabel: words.longer,
      canDecrease: form.interval.canShorten, canIncrease: form.interval.canLengthen
    ) { edit(.interval(.init(isLonger: $0))) }
    .accessibilityIdentifier("automation.form.interval")
  }

  private var end: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      AutomationDatePicker(
        title: words.end, at: form.endsAt, latest: form.latest, timeZone: form.timeZone
      ) { AutomationsEditCommand(formId: formId, edit: .end(.init(at: $0))) }
      .accessibilityIdentifier("automation.form.end")
      RycoFlow(spacing: .ryco.x2) {
        ForEach(form.ends, id: \.id) { choice in
          Button {
            edit(.endAfter(.init(id: choice.id)))
          } label: {
            Text(choice.label)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(choice.isSelected ? .ryco.primaryForeground : .ryco.foreground)
              .padding(.horizontal, .ryco.x3)
              .frame(minHeight: .ryco.touchTarget)
              .background(choice.isSelected ? .ryco.primary : .ryco.subtle, in: .capsule)
          }
          .buttonStyle(.rycoPress())
          .accessibilityAddTraits(choice.isSelected ? .isSelected : [])
        }
      }
      problems(.end)
    }
    .fieldPadding()
    .id(AutomationsField.end)
  }

  private var howToRun: some View {
    RycoListSection(words.eachRun) {
      AutomationPicker(
        focus: $focus, title: words.runsIn, value: form.placeLabel, choices: form.places
      ) {
        edit(.place(.init(id: $0)))
      }
      .accessibilityIdentifier("automation.form.place")
      if let chat = form.chatLabel {
        AutomationPicker(
          focus: $focus, title: words.chat, value: chat, choices: chats,
          searchPrompt: words.searchChats,
          emptyMessage: words.noChats
        ) { edit(.chat(.init(id: $0))) }
        .accessibilityIdentifier("automation.form.chat")
      }
      if form.branch != nil {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          label(words.branch)
          RycoTextField(words.branchPlaceholder, text: $branch, isCode: true)
            .focused($focus, equals: .branch)
            .submitLabel(.done)
            .accessibilityLabel(words.branch)
            .accessibilityIdentifier("automation.form.branch")
          Text(words.branchNote).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        .fieldPadding()
      }
      if form.hasModel {
        VStack(alignment: .leading, spacing: 0) {
          AutomationPicker(
            focus: $focus, title: words.model, value: form.modelLabel, choices: models,
            searchPrompt: words.searchModels, emptyMessage: words.noModels
          ) { edit(.model(.init(id: $0))) }
          .accessibilityIdentifier("automation.form.model")
          problems(.model).padding(.horizontal, .ryco.x4)
        }
        .id(AutomationsField.model)
        ForEach(form.options, id: \.id) { option in
          AutomationPicker(
            focus: $focus, title: option.label, value: option.value, choices: option.choices
          ) {
            edit(.modelOption(.init(option: option.id, choice: $0)))
          }
        }
      } else {
        RycoListRow(words.model, value: form.modelLabel)
      }
      AutomationPicker(
        focus: $focus, title: words.permissions, value: form.permission, choices: form.permissions
      ) { edit(.permission(.init(id: $0))) }
      .accessibilityIdentifier("automation.form.permissions")
      if let tokenMode = form.tokenMode {
        AutomationPicker(
          focus: $focus, title: words.tokens, value: tokenMode.value, choices: tokenMode.choices
        ) { edit(.tokenMode(.init(id: $0))) }
        .accessibilityIdentifier("automation.form.tokens")
      }
      if let unattended = form.unattended {
        Toggle(
          isOn: Binding {
            unattended.isOn
          } set: {
            edit(.unattended(.init(isOn: $0)))
          }
        ) {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(unattended.label).rycoFont(.body).foregroundStyle(.ryco.foreground)
            Text(unattended.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .tint(.ryco.switchActive)
        .fieldPadding()
        .accessibilityIdentifier("automation.form.unattended")
      }
    }
  }

  private func label(_ text: String) -> some View {
    Text(text).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foregroundMuted)
  }

  @ViewBuilder private func problems(_ field: AutomationsField) -> some View {
    ForEach(form.problems.filter { $0.field == field }, id: \.text) { problem in
      VStack(alignment: .leading, spacing: 0) {
        Text(problem.text).rycoFont(.footnote).foregroundStyle(.ryco.dangerForeground)
        if let fix = problem.fix {
          Button {
            edit(.fix(.init(field: field)))
          } label: {
            Text(fix)
              .rycoFont(.footnote, .bold)
              .foregroundStyle(.ryco.primary)
              .frame(minHeight: .ryco.touchTarget)
              .contentShape(.rect)
          }
          .buttonStyle(.rycoPress())
        }
      }
    }
  }

  private func edit(_ edit: AutomationsEdit) {
    // Whoever turns to another field has finished writing.
    if case .text = edit {} else { focus = nil }
    core.send(AutomationsEditCommand(formId: formId, edit: edit))
  }

  private func save(on page: ScrollViewProxy) {
    focus = nil
    Task {
      // What was typed last may still be on its way.
      await core.attempt(
        AutomationsEditCommand(formId: formId, edit: .text(.init(field: .prompt, text: prompt))))
      await core.attempt(
        AutomationsEditCommand(formId: formId, edit: .text(.init(field: .title, text: title))))
      if form.branch != nil {
        await core.attempt(
          AutomationsEditCommand(formId: formId, edit: .text(.init(field: .branch, text: branch))))
      }
      let answer = await core.attempt(AutomationsSaveCommand(formId: formId))
      if answer?.saved == true {
        router.close(ScheduleEditorRoute.name)
      } else if let problem = answer?.problem {
        refusals += 1
        withAnimation {
          if let field = problem.field {
            page.scrollTo(field, anchor: .center)
          } else {
            page.scrollTo(Self.top, anchor: .top)
          }
        }
        AccessibilityNotification.Announcement(problem.text).post()
      }
    }
  }
}

extension View {
  fileprivate func fieldPadding() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
  }
}

/// A row that opens its choices.
private struct AutomationPicker: View {
  @FocusState.Binding var focus: AutomationsTextField?
  let title: String
  let value: String
  let choices: [AutomationsChoice]
  var searchPrompt: String?
  var emptyMessage = ""
  let onSelect: (String) -> Void

  @State private var isOpen = false

  var body: some View {
    Button {
      focus = nil
      isOpen = true
    } label: {
      RycoListRow(title, value: value) {
        RycoSymbol("chevron.up.chevron.down", size: 12).foregroundStyle(.ryco.iconSubtle)
      }
      // One step more, and "Permissions" does not fit on a line.
      .dynamicTypeSize(...DynamicTypeSize.accessibility4)
    }
    .buttonStyle(.rycoPress())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(value)
    .accessibilityAddTraits(.isButton)
    .rycoPopover(isPresented: $isOpen, width: 320) {
      RycoMenuPanel(
        choices.map {
          RycoMenuAction(id: $0.id, title: $0.label, subtitle: $0.detail, isOn: $0.isSelected)
        }, title: title, searchPrompt: searchPrompt, emptyMessage: emptyMessage,
        onSelect: onSelect)
    }
  }
}

/// The system's date and time, read in the automation's time zone.
private struct AutomationDatePicker: View {
  let title: String
  let at: Double
  let latest: Double
  let timeZone: String
  let edit: (Double) -> AutomationsEditCommand

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  /// Where the wheels stand until the core has followed the last of their turns.
  @State private var picked: Date?
  @State private var following: Task<Void, Never>?

  private static func date(_ milliseconds: Double) -> Date {
    Date(timeIntervalSince1970: milliseconds / 1000)
  }

  var body: some View {
    let now = Date.now
    let picker = DatePicker(
      title,
      selection: Binding {
        picked ?? Self.date(at)
      } set: {
        pick($0)
      }, in: min(now, Self.date(at))...max(now, Self.date(latest), Self.date(at))
    )
    .rycoFont(.body)
    .foregroundStyle(.ryco.foreground)
    .tint(.ryco.primary)
    .environment(\.timeZone, TimeZone(identifier: timeZone) ?? .current)
    .environment(\.locale, .shown)
    if textSize.isAccessibilitySize {
      // Beside the picker nothing is left for the words.
      VStack(alignment: .leading, spacing: .ryco.x2) {
        Text(title)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .accessibilityHidden(true)
        picker.labelsHidden()
      }
    } else {
      picker
    }
  }

  private func pick(_ date: Date) {
    picked = date
    following?.cancel()
    following = Task {
      await core.attempt(edit((date.timeIntervalSince1970 * 1000).rounded()))
      if !Task.isCancelled { picked = nil }
    }
  }
}

extension Locale {
  /// The app's language with the region's habits. The system's own controls take their words from
  /// the languages this app is built in, and its catalogs are the core's.
  fileprivate static var shown: Locale {
    guard let language = Locale.preferredLanguages.first else { return .current }
    var parts = Locale.Components(locale: .current)
    parts.languageComponents = Locale.Language.Components(identifier: language)
    parts.languageComponents.region = Locale.current.region
    return Locale(components: parts)
  }
}
