import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// One task: its text, when and where it is due, its chats, links and files. Every change saves at
/// once.
struct TaskDetailScreen: View {
  @State private var topic: TasksDetailTopic

  init(_ route: TaskDetailRoute) {
    _topic = State(
      initialValue: TasksDetailTopic(environmentId: route.environmentId, taskId: route.taskId))
  }

  var body: some View { TaskWordsReader { TaskSheet(topic: topic) } }
}

private struct TaskSheet: View {
  let topic: TasksDetailTopic

  @Environment(TaskWords.self) private var words

  var body: some View {
    TopicReader(topic) { store, state in
      if let task = state.task {
        TaskDetailForm(target: topic, store: store, task: task)
      } else if let missing = state.missing {
        ScrollView {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .padding(.top, 64)
        }
        .scrollBounceBehavior(.basedOnSize)
        .accessibilityIdentifier("task.missing")
      }
    }
    .navigationTitle(words.task)
  }
}

private struct TaskDetailForm: View {
  let target: TasksDetailTopic
  let store: TopicStore<TasksDetailTopic>
  let task: TasksDetail

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(Router.self) private var router

  var body: some View {
    let isReadOnly = task.readOnly != nil
    ScrollView {
      VStack(spacing: .ryco.x5) {
        VStack(spacing: .ryco.x3) {
          heading
          TaskNotesField(target: target, task: task)
          chatButtons
        }
        TaskFieldsSection(target: target, store: store, task: task).disabled(isReadOnly)
        chats
        Group {
          TaskLinksSection(target: target, links: store.lists.links.rows, task: task)
          TaskFilesSection(target: target, files: store.lists.files.rows, task: task)
          Button(words.deleteTask, action: delete)
            .buttonStyle(DeleteStyle())
            .accessibilityIdentifier("task.delete")
        }
        .disabled(isReadOnly)
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x2)
      .padding(.bottom, .ryco.x8)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("task.detail")
    // In the bar: a line that comes and goes in the page would move it under the finger.
    .toolbar { if task.saving { SavingNote() } }
  }

  private var heading: some View {
    HStack(alignment: .top, spacing: 0) {
      TaskCheckbox(isChecked: task.done, label: task.checkLabel, size: 26) {
        core.send(
          TasksSetDoneCommand(
            environmentId: target.environmentId, taskId: target.taskId, done: !task.done))
      }
      .accessibilityIdentifier("task.check")
      // The ring stands at the edge of the cards below.
      .padding(.leading, -.ryco.x3)
      TaskTitleField(target: target, task: task).padding(.top, .ryco.x3)
    }
    .disabled(task.readOnly != nil)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: Chats

  private var chatButtons: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let chat = task.opens {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x2) { openAndAnother(chat) }
          VStack(spacing: .ryco.x2) { openAndAnother(chat) }
        }
      } else if task.canStart {
        Button(action: start) { ChatButtonLabel(words.startChat, symbol: "sparkles") }
          .buttonStyle(ChatButtonStyle(isPrimary: true))
          .accessibilityHint(words.startChatHint)
          .accessibilityIdentifier("task.start")
      }
      if let reason = task.readOnly {
        TaskOfflineNote(text: reason).accessibilityIdentifier("task.read-only")
      } else if let hint = task.hint {
        Text(hint)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x1)
      }
    }
  }

  @ViewBuilder private func openAndAnother(_ chat: TasksChatTarget) -> some View {
    Button {
      router.open(ThreadRoute(chat))
    } label: {
      ChatButtonLabel(words.openChat, symbol: "bubble.left.fill")
    }
    .buttonStyle(ChatButtonStyle(isPrimary: true))
    .accessibilityIdentifier("task.open-chat")
    if task.canStart {
      Button(action: start) {
        ChatButtonLabel(words.another, symbol: "plus", weight: .medium, fills: false)
      }
      .buttonStyle(ChatButtonStyle(isPrimary: false))
      .accessibilityLabel(words.startAnotherChat)
      .accessibilityIdentifier("task.start-another")
    }
  }

  @ViewBuilder private var chats: some View {
    let chats = store.lists.chats.rows
    if !chats.isEmpty {
      RycoListSection(task.chatsTitle, hasSymbols: true) {
        ForEach(chats) { row in
          let chat = row.value
          Button {
            if let chat = chat.chat { router.open(ThreadRoute(chat)) }
          } label: {
            RycoListRow(
              chat.title, detail: chat.detail, symbol: chat.linked ? "link" : "bubble.left"
            ) {
              Text(chat.status.label)
                .rycoFont(size: 15, .medium)
                .foregroundStyle(chat.status.tone.color)
                .multilineTextAlignment(.trailing)
            }
          }
          .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
          .disabled(chat.chat == nil)
          .accessibilityIdentifier("task.chat.\(chat.id)")
        }
      }
    }
  }

  private func start() {
    Task {
      let command = TasksStartChatCommand(
        environmentId: target.environmentId, taskId: target.taskId)
      guard let start = await core.attempt(command)?.start else { return }
      // In place of this sheet.
      router.openOverSheets(NewTaskRoute(start))
    }
  }

  private func delete() {
    Task {
      let command = TasksRemoveCommand(environmentId: target.environmentId, taskId: target.taskId)
      if await core.attempt(command)?.removed == true { router.close(.taskDetail) }
    }
  }
}

private struct SavingNote: ToolbarContent {
  @Environment(TaskWords.self) private var words

  var body: some ToolbarContent {
    if #available(iOS 26, *) {
      ToolbarItem(placement: .topBarTrailing) { text }.sharedBackgroundVisibility(.hidden)
    } else {
      ToolbarItem(placement: .topBarTrailing) { text }
    }
  }

  private var text: some View {
    Text(words.saving)
      .rycoFont(.caption)
      // The bar does not grow with the text.
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
      .foregroundStyle(.ryco.foregroundTertiary)
      .fixedSize()
      .accessibilityIdentifier("task.saving")
  }
}

private struct ChatButtonLabel: View {
  private let title: String
  private let symbol: String
  private let weight: RycoFontWeight
  private let fills: Bool

  init(_ title: String, symbol: String, weight: RycoFontWeight = .bold, fills: Bool = true) {
    self.title = title
    self.symbol = symbol
    self.weight = weight
    self.fills = fills
  }

  var body: some View {
    HStack(spacing: .ryco.x2) {
      RycoSymbol(symbol, size: 15)
      Text(title).rycoFont(size: 15, weight).lineLimit(1)
    }
    .frame(maxWidth: fills ? .infinity : nil)
  }
}

private struct ChatButtonStyle: ButtonStyle {
  let isPrimary: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(isPrimary ? .ryco.primaryForeground : .ryco.foreground)
      .padding(.horizontal, .ryco.x4)
      .frame(minHeight: 48)
      .background(isPrimary ? .ryco.primary : .ryco.card, in: .ryco(.card))
      .contentShape(.ryco(.card))
      .opacity(configuration.isPressed ? 0.8 : 1)
  }
}

private struct DeleteStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(size: 15, .medium)
      .foregroundStyle(.ryco.dangerForeground)
      .frame(maxWidth: .infinity, minHeight: 48)
      .background(configuration.isPressed ? .ryco.subtle : .ryco.card, in: .ryco(.card))
      .contentShape(.ryco(.card))
      .opacity(isEnabled ? 1 : 0.4)
  }
}

// MARK: - Text

private struct TaskTitleField: View {
  let target: TasksDetailTopic
  let task: TasksDetail

  @Environment(TaskWords.self) private var words
  @FocusState private var isFocused: Bool

  var body: some View {
    TaskText(
      target: target, field: .title, value: task.title, maxLength: task.titleMaxLength,
      isFocused: $isFocused
    ) { text in
      TextField(
        words.title, text: text, prompt: Text(words.title).foregroundStyle(.ryco.placeholder),
        axis: .vertical
      )
      .strikethrough(task.done)
    }
    .rycoFont(size: 22, lineHeight: 28, .bold)
    .foregroundStyle(.ryco.foreground)
    .submitLabel(.done)
    .accessibilityLabel(words.title)
    .accessibilityIdentifier("task.title")
  }
}

private struct TaskNotesField: View {
  let target: TasksDetailTopic
  let task: TasksDetail

  @Environment(TaskWords.self) private var words
  @FocusState private var isFocused: Bool

  var body: some View {
    TaskText(
      target: target, field: .notes, value: task.notes, maxLength: task.notesMaxLength,
      isFocused: $isFocused
    ) { text in
      TextField(
        words.notes, text: text,
        prompt: Text(task.notesPlaceholder).foregroundStyle(.ryco.placeholder), axis: .vertical)
    }
    .rycoFont(size: 15, lineHeight: 21)
    .foregroundStyle(.ryco.foreground)
    .accessibilityLabel(words.notes)
    .accessibilityIdentifier("task.notes")
    .frame(maxWidth: .infinity, minHeight: 80, alignment: .topLeading)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .background(.ryco.card, in: .ryco(.card))
    .contentShape(.rect)
    // The empty part of the card belongs to the field too.
    .onTapGesture { isFocused = true }
    .disabled(task.readOnly != nil)
  }
}

/// A text of the task. The core shows someone else's edit; what is being typed is the person's.
private struct TaskText<Field: View>: View {
  let target: TasksDetailTopic
  let field: TasksTextField
  let value: String
  var maxLength: Int?
  let isFocused: FocusState<Bool>.Binding
  @ViewBuilder let content: (Binding<String>) -> Field

  @Environment(RycoCore.self) private var core
  @State private var text: String

  init(
    target: TasksDetailTopic, field: TasksTextField, value: String, maxLength: Int? = nil,
    isFocused: FocusState<Bool>.Binding, @ViewBuilder content: @escaping (Binding<String>) -> Field
  ) {
    self.target = target
    self.field = field
    self.value = value
    self.maxLength = maxLength
    self.isFocused = isFocused
    self.content = content
    _text = State(initialValue: value)
  }

  var body: some View {
    content(Binding { text } set: { type($0) })
      .focused(isFocused)
      .onChange(of: isFocused.wrappedValue) { _, isFocused in if !isFocused { end() } }
      .onChange(of: value) { if !isFocused.wrappedValue { text = value } }
  }

  private func type(_ typed: String) {
    guard typed != text else { return }
    var typed = typed
    if field == .title, typed.contains("\n") {
      // Return ends the edit; a pasted line break becomes a space.
      let isReturn = typed.count == text.count + 1
      typed = typed.replacingOccurrences(of: "\n", with: isReturn ? "" : " ")
      if isReturn { isFocused.wrappedValue = false }
    }
    if let maxLength { typed = typed.cut(to: maxLength) }
    text = typed
    core.send(
      TasksWriteCommand(
        environmentId: target.environmentId, taskId: target.taskId, field: field, text: typed))
  }

  private func end() {
    Task {
      let command = TasksEndEditingCommand(
        environmentId: target.environmentId, taskId: target.taskId, field: field)
      guard let saved = await core.attempt(command)?.text, !isFocused.wrappedValue else { return }
      text = saved
    }
  }
}

// MARK: - Links

private struct TaskLinksSection: View {
  let target: TasksDetailTopic
  let links: [KeyedRow<TasksLink>]
  let task: TasksDetail

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(TaskWords.self) private var words
  @Environment(\.openURL) private var openURL
  @State private var prompt: TasksLinkPrompt?
  @State private var isAsking = false
  @State private var text = ""

  var body: some View {
    RycoListSection(words.links, hasSymbols: true) {
      if links.isEmpty { TaskEmptyRow(text: task.linksNote) }
      ForEach(links) { row in
        let link = row.value
        HStack(spacing: 0) {
          Button {
            open(link)
          } label: {
            RycoListRow(link.label, detail: link.detail, symbol: link.kind.symbol)
          }
          .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
          .allowsHitTesting(link.url != nil || link.chat != nil)
          .accessibilityIdentifier("task.link.\(link.kind.rawValue)")
          TaskRemoveButton(label: link.removeLabel) {
            core.send(
              TasksRemoveLinkCommand(
                environmentId: target.environmentId, taskId: target.taskId, linkId: link.id))
          }
        }
      }
      RycoMenu(actions, title: words.link, onSelect: add) { TaskAddRow(title: words.addLink) }
        .accessibilityIdentifier("task.add-link")
    }
    .rycoAlert(prompt?.title ?? "", isPresented: $isAsking, presenting: prompt) { prompt in
      TextField(prompt.title, text: $text)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
      Button(words.cancel, role: .cancel) {}
      Button(words.add) { addLink(prompt.kind, text) }
    } message: {
      Text($0.message)
    }
  }

  private var actions: [RycoMenuAction] {
    var actions = task.linkPrompts.map {
      RycoMenuAction(
        id: $0.kind.rawValue, title: $0.menu,
        systemImage: $0.kind == .branch ? "arrow.triangle.branch" : "link")
    }
    if !task.linkableChats.isEmpty {
      actions.append(
        RycoMenuAction(
          id: "chats", title: words.aChat, systemImage: "bubble.left",
          children: task.linkableChats.map {
            RycoMenuAction(id: Self.chatPrefix + $0.id, title: $0.title)
          }))
    }
    return actions
  }

  private func addLink(_ kind: TasksLinkPromptKind, _ text: String) {
    Task {
      // What is wrong with it shows as an alert, which cannot open while this one closes.
      try? await Task.sleep(for: .milliseconds(400))
      core.send(
        TasksAddLinkCommand(
          environmentId: target.environmentId, taskId: target.taskId, kind: kind, text: text))
    }
  }

  private static let chatPrefix = "chat:"

  private func add(_ id: String) {
    if id.hasPrefix(Self.chatPrefix) {
      core.send(
        TasksLinkChatCommand(
          environmentId: target.environmentId, taskId: target.taskId,
          chatId: String(id.dropFirst(Self.chatPrefix.count))))
    } else if let chosen = task.linkPrompts.first(where: { $0.kind.rawValue == id }) {
      // The alert would give the keyboard back to the notes, which scrolls away from the links.
      UIApplication.shared.endEditing()
      text = ""
      prompt = chosen
      isAsking = true
    }
  }

  private func open(_ link: TasksLink) {
    if let url = link.url.flatMap(URL.init(string:)) {
      openURL(url)
    } else if let chat = link.chat {
      router.open(ThreadRoute(chat))
    }
  }
}

// MARK: - Files

private struct TaskFilesSection: View {
  let target: TasksDetailTopic
  let files: [KeyedRow<TasksFile>]
  let task: TasksDetail

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @State private var source: AttachmentSource?
  /// Files the app is still making its copies of.
  @State private var copying = 0

  var body: some View {
    RycoListSection(words.files, hasSymbols: true) {
      if files.isEmpty, copying == 0 { TaskEmptyRow(text: task.filesNote) }
      ForEach(files) { row in
        let file = row.value
        HStack(spacing: 0) {
          RycoListRow(file.name, detail: file.detail, symbol: file.state.symbol)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("task.file.\(file.state.rawValue)")
          if let label = file.removeLabel {
            TaskRemoveButton(label: label) {
              core.send(
                TasksRemoveFileCommand(
                  environmentId: target.environmentId, taskId: target.taskId, fileId: file.id))
            }
          }
        }
      }
      if copying > 0 {
        RycoListRow(words.addingFiles) { ProgressView().tint(.ryco.spinner) }
      }
      RycoMenu(
        AttachmentSource.actions(isDisabled: task.freeFileSlots == 0), title: words.attach,
        onSelect: { source = AttachmentSource(rawValue: $0) }
      ) {
        TaskAddRow(title: words.addFiles)
      }
      .accessibilityIdentifier("task.add-files")
    }
    .attachmentPicker(
      source: $source, freeSlots: task.freeFileSlots, acceptsFiles: task.acceptsFiles, onPick: add)
  }

  private func add(_ picked: [ComposerModel.Picked]) {
    copying += picked.count
    Task {
      defer { copying -= picked.count }
      var files: [TasksPickedFile] = []
      for file in picked {
        do {
          let copy = try await file.copied()
          files.append(
            TasksPickedFile(
              reference: copy.reference, name: copy.name, mimeType: copy.mimeType,
              sizeBytes: copy.sizeBytes))
        } catch {
          CoreNotices.shared.say(words.notAttached, detail: error.localizedDescription)
        }
      }
      guard !files.isEmpty else { return }
      await core.attempt(
        TasksAddFilesCommand(
          environmentId: target.environmentId, taskId: target.taskId, files: files),
        orSay: words.notAttached)
    }
  }
}

// MARK: - Rows

struct TaskRemoveButton: View {
  let label: String
  let action: () -> Void

  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      RycoSymbol("xmark", size: 11, weight: .semibold)
        .foregroundStyle(.ryco.iconSubtle)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel(label)
  }
}

private struct TaskEmptyRow: View {
  let text: String

  var body: some View {
    Text(text)
      .rycoFont(size: 15, lineHeight: 20)
      .foregroundStyle(.ryco.foregroundTertiary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 52)
  }
}

private struct TaskAddRow: View {
  let title: String

  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    HStack(spacing: .ryco.x3) {
      RycoSymbol("plus.circle.fill", size: 20).frame(width: 24, height: 24)
      Text(title)
        .rycoFont(size: 17, lineHeight: 23)
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
    }
    .foregroundStyle(.ryco.accent)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 52)
    .opacity(isEnabled ? 1 : 0.4)
    .contentShape(.rect)
  }
}

extension TasksLinkKind {
  fileprivate var symbol: String {
    switch self {
    case .pr: "arrow.triangle.pull"
    case .issue: "smallcircle.filled.circle"
    case .workItem: "ticket"
    case .branch: "arrow.triangle.branch"
    case .url: "link"
    case .thread: "bubble.left"
    }
  }
}

extension TasksFileState {
  fileprivate var symbol: String {
    switch self {
    case .image: "photo"
    case .file: "doc"
    case .uploading: "arrow.up.circle"
    case .failed: "exclamationmark.triangle"
    }
  }
}

extension String {
  /// At most this long as the core counts, in UTF-16 units, without half a character at the end.
  func cut(to maxLength: Int) -> String {
    guard utf16.count > maxLength else { return self }
    var cut = self
    while cut.utf16.count > maxLength { cut.removeLast() }
    return cut
  }
}

extension UIApplication {
  /// Takes the keyboard from whichever field has it.
  func endEditing() {
    sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
  }
}
