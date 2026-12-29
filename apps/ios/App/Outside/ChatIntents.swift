import AppIntents
import RycoHandOver

/// "Start a chat" in Shortcuts and Siri. The prompt goes to New Task as a share does, never into a
/// link, and the person sends it.
struct StartChatIntent: AppIntent {
  static let title = LocalizedStringResource("Start a chat", table: "Shortcuts")
  static let description = IntentDescription(
    LocalizedStringResource(
      "Opens a new chat with your prompt filled in. You send it yourself.", table: "Shortcuts"))
  static let openAppWhenRun = true

  @Parameter(
    title: LocalizedStringResource("Prompt", table: "Shortcuts"),
    description: LocalizedStringResource("What should the agent do?", table: "Shortcuts"),
    inputOptions: String.IntentInputOptions(multiline: true))
  var prompt: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Start a chat with \(\.$prompt)", table: "Shortcuts")
  }

  @MainActor func perform() async throws -> some IntentResult {
    let prompt = prompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !prompt.isEmpty else {
      OutsideLinks.shared.open("tasks/new")
      return .result()
    }
    guard let draft = try ShareInbox.fromMainBundle()?.begin() else { throw HandOverUnavailable() }
    try draft.finish(SharedContent(texts: [prompt]))
    OutsideLinks.shared.open(ShareInbox.path(of: draft.id))
    return .result()
  }
}

/// The build is not signed for the App Group.
private struct HandOverUnavailable: Error, CustomLocalizedStringResourceConvertible {
  var localizedStringResource: LocalizedStringResource {
    LocalizedStringResource(
      "Open Ryco once, so that this can be handed over.", table: "Shortcuts")
  }
}

struct OpenChatIntent: OpenIntent {
  static let title = LocalizedStringResource("Open chat", table: "Shortcuts")
  static let description = IntentDescription(
    LocalizedStringResource("Opens one of your chats in Ryco.", table: "Shortcuts"))
  static let openAppWhenRun = true

  @Parameter(title: LocalizedStringResource("Chat", table: "Shortcuts"))
  var target: ChatEntity

  static var parameterSummary: some ParameterSummary {
    Summary("Open \(\.$target)", table: "Shortcuts")
  }

  @MainActor func perform() async throws -> some IntentResult {
    OutsideLinks.shared.open(target.path)
    return .result()
  }
}

/// A chat by its title, from what the app saved for Shortcuts while the workspace was open.
struct ChatEntity: AppEntity {
  static let typeDisplayRepresentation = TypeDisplayRepresentation(
    name: LocalizedStringResource("Chat", table: "Shortcuts"))
  static let defaultQuery = ChatQuery()

  let id: String
  let title: String
  let path: String

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }

  fileprivate init(_ chat: KnownChat) {
    id = chat.id
    title = chat.title
    path = chat.path
  }
}

struct ChatQuery: EntityStringQuery {
  /// A list to pick from; the search finds the rest.
  private static let suggested = 30

  func entities(for identifiers: [String]) async throws -> [ChatEntity] {
    let wanted = Set(identifiers)
    return known().filter { wanted.contains($0.id) }
  }

  func entities(matching text: String) async throws -> [ChatEntity] {
    known().filter { $0.title.localizedStandardContains(text) }
  }

  func suggestedEntities() async throws -> [ChatEntity] { Array(known().prefix(Self.suggested)) }

  private func known() -> [ChatEntity] {
    (KnownChats.fromMainBundle()?.read() ?? []).map(ChatEntity.init)
  }
}

/// No phrase names a chat: Siri would be given every title to listen for.
struct RycoShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartChatIntent(),
      phrases: ["Start a chat in \(.applicationName)", "New chat in \(.applicationName)"],
      shortTitle: LocalizedStringResource("Start a chat", table: "Shortcuts"),
      systemImageName: "square.and.pencil")
    AppShortcut(
      intent: OpenChatIntent(),
      phrases: ["Open a chat in \(.applicationName)"],
      shortTitle: LocalizedStringResource("Open chat", table: "Shortcuts"),
      systemImageName: "bubble.left.and.text.bubble.right")
  }
}
