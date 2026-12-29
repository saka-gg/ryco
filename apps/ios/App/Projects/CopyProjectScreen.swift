import RycoDesign
import RycoRuntime
import SwiftUI

/// Copies a project to another machine: where to, what comes along and what runs there, then how
/// far the copy is. The copy goes on when this closes.
struct CopyProjectScreen: View {
  let topic: ProjectCopyPageTopic

  var body: some View {
    TopicReader(topic) { store, state in
      Group {
        if let missing = state.missing {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("copy.missing")
        } else if let form = state.form {
          CopyProjectForm(topic: topic, lists: store.lists, form: form)
        } else if let progress = state.progress {
          CopyProjectProgress(topic: topic, steps: store.lists.steps, progress: progress)
        }
      }
      .navigationTitle(state.title)
    }
    .navigationTitle("")
  }
}

private struct CopyProjectForm: View {
  let topic: ProjectCopyPageTopic
  let lists: ProjectCopyPageTopic.Lists
  let form: ProjectCopyForm

  @Environment(RycoCore.self) private var core

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x6) {
        if let notice = form.notice {
          RycoNotice(notice.text, tone: .info) {
            if let discard = notice.discard {
              Button(discard) { core.send(topic.discardStopped) }
                .buttonStyle(.rycoNotice())
                .accessibilityIdentifier("copy.discard")
            }
          }
          .accessibilityIdentifier("copy.notice")
        }
        source
        targets
        if let folder = form.folder { CopyFolder(topic: topic, folder: folder) }
        if !lists.modes.rows.isEmpty {
          CopySection(form.modesTitle) {
            choices(lists.modes, id: "mode") { core.send(topic.pickMode($0)) }
          }
        }
        if !lists.bring.rows.isEmpty {
          RycoListSection(form.bringTitle) { options(lists.bring) }
        }
        if !lists.after.rows.isEmpty { after }
        InlineFooter { footer }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x6)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("copy.page")
    .pinnedFooter { footer }
  }

  @ViewBuilder private var source: some View {
    if lists.sources.rows.isEmpty {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(form.from).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
        Text(form.fromPath)
          .rycoMono(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("copy.from")
    } else {
      CopySection(form.sourcesTitle) {
        choices(lists.sources, id: "source") { core.send(topic.pickSource($0)) }
      }
    }
  }

  private var targets: some View {
    CopySection(form.targetsTitle) {
      if let none = form.noTargets {
        CopyNote(none).accessibilityIdentifier("copy.none")
      }
      choices(lists.targets, id: "target", symbol: "desktopcomputer") {
        core.send(topic.pickTarget($0))
      }
      if let already = form.alreadyOn { CopyNote(already) }
    }
  }

  private var after: some View {
    VStack(alignment: .leading, spacing: .ryco.x4) {
      RycoListSection(form.afterTitle) { options(lists.after) }
      if let setup = form.setup {
        CopyField(
          label: setup.label, placeholder: setup.placeholder, value: setup.command, isCode: true
        ) { core.send(topic.setSetupCommand($0)) }
        .accessibilityIdentifier("copy.setup.command")
      }
      if let followUp = form.followUp {
        CopyField(label: followUp.label, placeholder: "", value: followUp.prompt, isCode: false) {
          core.send(topic.setFollowUpPrompt($0))
        }
        .accessibilityIdentifier("copy.followUp.prompt")
      }
    }
  }

  private func choices(
    _ list: KeyedList<ProjectCopyChoice>, id: String, symbol: String? = nil,
    pick: @escaping (String) -> Void
  ) -> some View {
    ForEach(list.rows) { row in
      let choice = row.value
      RycoOptionRow(
        choice.label, detail: choice.detail, isSelected: choice.selected, detailLines: 4
      ) {
        pick(choice.id)
      } icon: {
        if let symbol { RycoSymbol(symbol, size: 18).foregroundStyle(.ryco.iconMuted) }
      }
      .disabled(!choice.enabled)
      .accessibilityIdentifier("copy.\(id).\(choice.label)")
    }
  }

  private func options(_ list: KeyedList<ProjectCopyOption>) -> some View {
    ForEach(list.rows) { row in
      let option = row.value
      RycoListRow(option.label, detail: option.detail) {
        Toggle(
          option.label,
          isOn: Binding { option.on } set: { core.send(topic.setOption(option.kind, $0)) }
        )
        .labelsHidden()
        .tint(.ryco.switchActive)
        .disabled(!option.enabled)
        .accessibilityHint(option.detail ?? "")
        .accessibilityIdentifier("copy.option.\(option.id)")
      }
    }
  }

  private var footer: some View {
    CopyFooter {
      if let status = form.status {
        Text(status)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(form.statusIsProblem ? .ryco.dangerForeground : .ryco.foregroundMuted)
          .lineLimit(6)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityIdentifier("copy.status")
      }
      if let again = form.checkAgain {
        Button {
          core.send(topic.checkAgain)
        } label: {
          Text(again).frame(maxWidth: .infinity)
        }
        .buttonStyle(.rycoQuiet)
        .accessibilityIdentifier("copy.checkAgain")
      }
      Button {
        core.send(topic.start)
      } label: {
        Text(form.start).frame(maxWidth: .infinity)
      }
      .buttonStyle(.rycoPrimary(.large))
      .disabled(!form.canStart)
      .accessibilityIdentifier("copy.start")
    }
  }
}

/// Where the project's folder goes there, and another place for it.
private struct CopyFolder: View {
  let topic: ProjectCopyPageTopic
  let folder: ProjectCopyFolder

  @Environment(RycoCore.self) private var core
  @State private var isChanging = false
  @State private var parent = ""
  @FocusState private var isFocused: Bool

  var body: some View {
    CopySection(folder.title) {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        if let path = folder.path {
          Text(path)
            .rycoMono(.footnote)
            .foregroundStyle(.ryco.foreground)
            .textSelection(.enabled)
            .accessibilityIdentifier("copy.folder.path")
        } else {
          ProgressView().controlSize(.small).tint(.ryco.spinner)
        }
        if let tag = folder.tag {
          Text(tag)
            .rycoFont(.label, .medium)
            .foregroundStyle(folder.tagStandsOut ? .ryco.warning : .ryco.foregroundMuted)
        }
        if !folder.note.isEmpty {
          folder.note.text
            .rycoFont(.footnote, leading: .relaxed)
            .foregroundStyle(folder.isProblem ? .ryco.dangerForeground : .ryco.foregroundMuted)
            .accessibilityIdentifier("copy.folder.note")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .rycoCard()
      if isChanging { editor } else { actions }
    }
  }

  private var actions: some View {
    RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x2) {
      if let change = folder.change {
        Button(change) {
          parent = folder.parent
          isChanging = true
          isFocused = true
        }
        .buttonStyle(.rycoRowAction)
        .accessibilityIdentifier("copy.folder.change")
      }
      if let suggested = folder.suggested, folder.change != nil {
        Button(suggested) { core.send(topic.setParent(nil)) }
          .buttonStyle(.rycoRowAction)
          .accessibilityIdentifier("copy.folder.suggested")
      }
    }
  }

  private var editor: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      CopyFieldLabel(folder.parentLabel)
      TextField(
        folder.parentLabel, text: $parent,
        prompt: Text(folder.parentPlaceholder).foregroundStyle(.ryco.placeholder)
      )
      .textFieldStyle(.plain)
      .rycoMono(.footnote)
      .rycoInputSurface()
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .submitLabel(.done)
      .focused($isFocused)
      .onSubmit(use)
      .accessibilityIdentifier("copy.folder.parent")
      HStack(spacing: .ryco.x2) {
        Button(folder.use, action: use)
          .buttonStyle(.rycoPrimary(.compact))
          .accessibilityIdentifier("copy.folder.use")
        Button(folder.cancel) { isChanging = false }.buttonStyle(.rycoRowAction)
      }
    }
  }

  private func use() {
    core.send(topic.setParent(parent))
    isChanging = false
  }
}

private struct CopyProjectProgress: View {
  let topic: ProjectCopyPageTopic
  let steps: KeyedList<ProjectCopyStep>
  let progress: ProjectCopyProgress

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x6) {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          Text(progress.heading)
            .rycoFont(.title, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("copy.progress")
          Text(progress.detail)
            .rycoFont(.body, leading: .relaxed)
            .foregroundStyle(
              progress.hasFailed ? .ryco.dangerForeground : .ryco.foregroundSecondary
            )
            .textSelection(.enabled)
        }
        VStack(alignment: .leading, spacing: .ryco.x4) {
          ForEach(steps.rows) { CopyStepRow(step: $0.value) }
        }
        InlineFooter { footer }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x6)
    }
    .accessibilityIdentifier("copy.steps")
    .pinnedFooter { footer }
  }

  private var footer: some View {
    CopyFooter(fraction: progress.cancel == nil ? nil : progress.percent / 100) {
      if let note = progress.footer { CopyNote(note) }
      if let project = progress.project {
        if let task = progress.startTask {
          button(task, isPrimary: true) {
            leave()
            router.open(
              NewTaskRoute(environmentId: project.environmentId, projectId: project.projectId))
          }
          .accessibilityIdentifier("copy.startTask")
        }
        if let open = progress.openProject {
          button(open) {
            leave()
            router.open(
              ProjectRoute(environmentId: project.environmentId, projectId: project.projectId))
          }
          .accessibilityIdentifier("copy.openProject")
        }
      }
      if let retry = progress.retry {
        button(retry, isPrimary: true) { core.send(topic.retry) }
          .accessibilityIdentifier("copy.retry")
      }
      if let background = progress.background {
        button(background, isPrimary: true, action: leave)
          .accessibilityIdentifier("copy.background")
      }
      if let cancel = progress.cancel {
        button(cancel) { core.send(topic.cancel) }.accessibilityIdentifier("copy.cancel")
      }
      if let done = progress.done {
        button(done, action: leave).accessibilityIdentifier("copy.done")
      }
    }
  }

  private func leave() { router.close(.copyProject) }

  @ViewBuilder private func button(
    _ title: String, isPrimary: Bool = false, action: @escaping () -> Void
  ) -> some View {
    let label = Button(action: action) { Text(title).frame(maxWidth: .infinity) }
    if isPrimary {
      label.buttonStyle(.rycoPrimary(.large))
    } else {
      label.buttonStyle(.rycoQuiet)
    }
  }
}

private struct CopyStepRow: View {
  let step: ProjectCopyStep

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: .ryco.x3) {
      mark.frame(width: 22)
      VStack(alignment: .leading, spacing: .ryco.x1) {
        step.label.text
          .rycoFont(.body, step.status == .running ? .medium : .regular)
          .foregroundStyle(
            step.status == .pending ? .ryco.foregroundMuted : .ryco.foreground)
        if let log = step.log {
          Text(log)
            .rycoMono(.caption)
            .foregroundStyle(
              step.status == .failed ? .ryco.dangerForeground : .ryco.foregroundMuted
            )
            .lineLimit(step.status == .failed ? nil : 2)
        }
      }
      Spacer(minLength: 0)
      if let percent = step.percent {
        Text(percent / 100, format: .percent.precision(.fractionLength(0)))
          .rycoFont(.footnote)
          .monospacedDigit()
          .foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityValue(step.statusLabel)
    .accessibilityIdentifier("copy.step.\(step.id)")
  }

  @ViewBuilder private var mark: some View {
    switch step.status {
    case .done: RycoSymbol("checkmark", size: 14).foregroundStyle(.ryco.icon)
    case .running: ProgressView().controlSize(.small).tint(.ryco.spinner)
    case .pending: RycoSymbol("circle", size: 12).foregroundStyle(.ryco.iconMuted)
    case .failed:
      RycoSymbol("exclamationmark.circle", size: 16).foregroundStyle(.ryco.dangerForeground)
    }
  }
}

private struct CopySection<Content: View>: View {
  let title: String
  let content: Content

  init(_ title: String, @ViewBuilder content: () -> Content) {
    self.title = title
    self.content = content()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(title)
        .rycoFont(.body, .medium)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
      content
    }
  }
}

private struct CopyNote: View {
  let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .rycoFont(.footnote, leading: .relaxed)
      .foregroundStyle(.ryco.foregroundMuted)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct CopyFieldLabel: View {
  let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foregroundMuted)
  }
}

/// A field that starts with what the core suggests and sends what is typed.
private struct CopyField: View {
  let label: String
  let placeholder: String
  let value: String
  let isCode: Bool
  let send: (String) -> Void

  @State private var text = ""
  @FocusState private var isFocused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      CopyFieldLabel(label).accessibilityHidden(true)
      field
        .textFieldStyle(.plain)
        .rycoInputSurface()
        .focused($isFocused)
        .accessibilityLabel(label)
    }
    .onAppear { text = value }
    .onChange(of: text) { if text != value { send(text) } }
    .onChange(of: value) { if !isFocused { text = value } }
  }

  @ViewBuilder private var field: some View {
    let prompt = Text(placeholder).foregroundStyle(.ryco.placeholder)
    if isCode {
      TextField(label, text: $text, prompt: prompt)
        .rycoMono(.footnote)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .keyboardType(.asciiCapable)
        .submitLabel(.done)
    } else {
      TextField(label, text: $text, prompt: prompt, axis: .vertical)
        .rycoFont(.body)
        .lineLimit(2...8)
    }
  }
}

private struct CopyFooter<Content: View>: View {
  var fraction: Double?
  @ViewBuilder let content: Content

  var body: some View {
    VStack(spacing: .ryco.x3) { content }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x3)
      .frame(maxWidth: .infinity)
      .background(Color.ryco.screen.ignoresSafeArea(edges: .bottom))
      .overlay(alignment: .top) {
        if let fraction { RycoLoadingStrip(progress: fraction) }
      }
  }
}

extension [ProjectCopySegment] {
  /// The sentence, with its paths and commands in the code font.
  fileprivate var text: Text {
    reduce(Text(verbatim: "")) { sentence, segment in
      let part = Text(verbatim: segment.text)
      return Text("\(sentence)\(segment.mono ? part.monospaced() : part)")
    }
  }
}

/// The page's own changes: each names the page it belongs to.
extension ProjectCopyPageTopic {
  fileprivate func pickSource(_ id: String) -> ProjectCopyPickSourceCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, id: id)
  }
  fileprivate func pickTarget(_ id: String) -> ProjectCopyPickTargetCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, id: id)
  }
  fileprivate func pickMode(_ id: String) -> ProjectCopyPickModeCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, id: id)
  }
  fileprivate func setOption(_ option: ProjectCopyOptionKind, _ on: Bool)
    -> ProjectCopySetOptionCommand
  {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, option: option, on: on)
  }
  fileprivate func setParent(_ path: String?) -> ProjectCopySetParentCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, path: path)
  }
  fileprivate func setSetupCommand(_ command: String) -> ProjectCopySetSetupCommandCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, command: command)
  }
  fileprivate func setFollowUpPrompt(_ prompt: String) -> ProjectCopySetFollowUpPromptCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId, prompt: prompt)
  }
  fileprivate var checkAgain: ProjectCopyCheckAgainCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId)
  }
  fileprivate var discardStopped: ProjectCopyDiscardStoppedCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId)
  }
  fileprivate var start: ProjectCopyStartCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId)
  }
  fileprivate var cancel: ProjectCopyCancelCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId)
  }
  fileprivate var retry: ProjectCopyRetryCommand {
    .init(
      environmentId: environmentId, projectId: projectId, targetEnvironmentId: targetEnvironmentId,
      copyId: copyId, resumeCopyId: resumeCopyId)
  }
}
