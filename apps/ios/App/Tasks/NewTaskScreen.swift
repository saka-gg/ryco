import RycoDesign
import RycoRuntime
import SwiftUI

/// Starts a task or a chat: where it works, over the composer that writes and sends it.
struct NewTaskScreen: View {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(AppModel.self) private var model
  /// The form is this screen's for as long as it is open, also after another one covered it.
  @State private var topic: NewTaskFormTopic
  /// A link to a share that is not on this phone any more; the form says so.
  @State private var lostShare: String?

  init(_ route: NewTaskRoute) {
    _lostShare = State(initialValue: route.share)
    _topic = State(
      initialValue: NewTaskFormTopic(
        formId: route.formId ?? UUID().uuidString.lowercased(), environmentId: route.environmentId,
        projectId: route.projectId, worktreeId: route.worktreeId,
        editLaunchKey: route.editLaunchKey, chat: route.chat == "1",
        localTaskId: route.localTaskId, prompt: route.prompt,
        repo: route.repo, pr: route.pr, provider: route.provider, model: route.model,
        sourcePullRequest: route.sourcePullRequest, sourceTitle: route.sourceTitle))
  }

  var body: some View {
    TopicReader(topic) { store, form in
      Group {
        if form.hasMachines {
          NewTaskFormView(formId: topic.formId, store: store, form: form)
        } else {
          ScrollView {
            RycoEmptyState(
              "No verified machine available",
              detail: "Verify an online machine with operator access before starting work.",
              variant: .plain, actionTitle: "Open Machines"
            ) { router.open(ConnectionsRoute()) }
          }
          .accessibilityIdentifier("newtask.no-machine")
        }
      }
      .navigationTitle(form.title)
      .onChange(of: form.hasMachines, initial: true) { _, canTake in
        if canTake { model.shares.formIsReady(topic.formId) }
      }
      .onAppear {
        guard lostShare != nil else { return }
        lostShare = nil
        core.send(NewTaskReceiveShareCommand(formId: topic.formId, share: nil))
      }
      .onChange(of: form.started, initial: true) {
        guard let chat = form.started else { return }
        router.open(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
      }
    }
  }
}

private struct NewTaskFormView: View {
  let formId: String
  let store: TopicStore<NewTaskFormTopic>
  let form: NewTaskFormTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var shrink = ComposerShrink()
  @FocusState private var isFolderFocused: Bool

  var body: some View {
    ScrollView {
      VStack(spacing: .ryco.x5) {
        ForEach(form.notices, id: \.id) { NewTaskNoticeView(formId: formId, notice: $0) }
        VStack(spacing: .ryco.x1) {
          Text("Work in")
            .rycoFont(.body)
            .foregroundStyle(.ryco.foregroundMuted)
          NewTaskProjectPicker(formId: formId, form: form, projects: store.lists.projects.rows) {
            isFolderFocused = true
          }
          NewTaskMachinePicker(
            formId: formId, selected: form.machine, machines: store.lists.machines.rows)
        }
        if let project = form.newProject {
          NewProjectCard(formId: formId, project: project, isFolderFocused: $isFolderFocused)
        }
        if scrollsLocation { location }
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("newtask.form")
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: .ryco.x2) {
        if !scrollsLocation { location }
        ComposerView(
          core: core, environmentId: form.composerEnvironmentId, threadId: formId, shrink: shrink,
          startsChat: true, onJumpToLatest: {})
      }
      .padding(.top, .ryco.x2)
      .background(Color.ryco.screen.ignoresSafeArea(edges: .bottom))
    }
  }

  /// Above the composer it would leave too little room, with the keyboard up, for the largest
  /// text and for the fields of a new project.
  private var scrollsLocation: Bool { textSize.isAccessibilitySize || form.newProject != nil }

  /// Where in the project the task works, or what a chat without one works in.
  @ViewBuilder private var location: some View {
    if let hint = form.project.hint {
      Text(hint)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .multilineTextAlignment(.center)
        .padding(.horizontal, .ryco.x4)
    }
    if let location = form.location {
      NewTaskLocationButton(
        formId: formId, location: location, worktrees: store.lists.worktrees.rows)
    }
  }
}

/// Something the form has to say: defaults that did not arrive, another model, a link's prompt.
private struct NewTaskNoticeView: View {
  let formId: String
  let notice: NewTaskNotice

  @Environment(RycoCore.self) private var core

  var body: some View {
    RycoNotice(notice.text, title: notice.title, tone: notice.isError ? .danger : .info) {
      if let action = notice.action {
        Button(action) { answer(accept: true) }
          .buttonStyle(.rycoNotice(isPrimary: true))
          .accessibilityIdentifier("newtask.notice.accept")
      }
      if notice.dismissable {
        Button("Dismiss") { answer(accept: false) }
          .buttonStyle(.rycoNotice())
          .accessibilityIdentifier("newtask.notice.dismiss")
      }
    }
    .rycoSurface(.clear, border: notice.isError ? .ryco.dangerBorder : .ryco.border, radius: .card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("newtask.notice.\(notice.id.rawValue)")
  }

  private func answer(accept: Bool) {
    core.send(NewTaskAnswerNoticeCommand(formId: formId, notice: notice.id, accept: accept))
  }
}

/// The folder and the name of a project that does not exist yet.
private struct NewProjectCard: View {
  let formId: String
  let project: NewTaskNewProject
  let isFolderFocused: FocusState<Bool>.Binding

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text("New project")
          .rycoFont(.body, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        Text(project.prompt)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      NewTaskTextField(
        "/srv/code/project", formId: formId, field: .projectPath, value: project.path
      )
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .focused(isFolderFocused)
      .accessibilityLabel("Workspace path")
      NewTaskTextField(
        project.titlePlaceholder, formId: formId, field: .projectTitle, value: project.title
      )
      .accessibilityLabel("Project name")
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x4)
    .rycoSurface(.ryco.card, border: .ryco.border, radius: .panel)
  }
}

/// A field of the form. The core may fill it in; what is being typed is the person's.
struct NewTaskTextField: View {
  private let prompt: String
  private let formId: String
  private let field: NewTaskField
  private let value: String

  @Environment(RycoCore.self) private var core
  @State private var text: String
  @FocusState private var isFocused: Bool

  init(_ prompt: String, formId: String, field: NewTaskField, value: String) {
    self.prompt = prompt
    self.formId = formId
    self.field = field
    self.value = value
    _text = State(initialValue: value)
  }

  var body: some View {
    RycoTextField(prompt, text: $text)
      .focused($isFocused)
      .submitLabel(.done)
      .accessibilityIdentifier("newtask.field.\(field.rawValue)")
      .onChange(of: text) {
        if text != value {
          core.send(NewTaskSetFieldCommand(formId: formId, field: field, text: text))
        }
      }
      .onChange(of: value) { if !isFocused, text != value { text = value } }
  }
}
