import RycoDesign
import RycoRuntime
import SwiftUI

/// The project's scripts, a field for any other command, and what was started from here.
struct ScriptsScreen: View {
  let environmentId: String
  let threadId: String

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var command = ""
  @State private var runner = CommandRunner()
  @State private var shown: Run?

  private struct Run: Identifiable { let id: String }

  var body: some View {
    TopicReader(ScriptsPageTopic(environmentId: environmentId, threadId: threadId)) {
      store, state in
      Group {
        if let missing = state.missing {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("scripts.missing")
        } else {
          page(store, state)
        }
      }
      .navigationTitle(state.texts.title)
    }
    .navigationTitle("")
    .sheet(item: $shown) { run in
      ScriptOutputSheet(environmentId: environmentId, threadId: threadId, runId: run.id)
    }
  }

  private func page(_ store: TopicStore<ScriptsPageTopic>, _ state: ScriptsPageTopic.State)
    -> some View
  {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x6) {
        if let problem = state.blocked ?? runner.error {
          RycoNotice(problem, tone: state.blocked == nil ? .danger : .info)
            .accessibilityIdentifier("scripts.notice")
        }
        if !store.lists.runs.rows.isEmpty {
          RycoListSection(state.texts.runs) {
            ForEach(store.lists.runs.rows) { row in
              Button { shown = Run(id: row.value.id) } label: {
                RycoListRow(row.value.name, detail: row.value.status) {
                  ScriptRunMark(tone: row.value.tone)
                  RycoRowChevron()
                }
              }
              .buttonStyle(.rycoPress)
              .accessibilityIdentifier("scripts.run.\(row.value.name)")
            }
          }
        }
        if store.lists.scripts.rows.isEmpty {
          if let none = state.noScripts {
            Text(none)
              .rycoFont(.footnote, leading: .relaxed)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.horizontal, .ryco.x2)
              .accessibilityIdentifier("scripts.none")
          }
        } else {
          RycoListSection(state.project, hasSymbols: true) {
            ForEach(store.lists.scripts.rows) { row in
              Button { start(script: row.value.id) } label: {
                RycoListRow(row.value.name, detail: row.value.detail, symbol: row.value.symbol) {
                  RycoSymbol("play.fill", size: 13).foregroundStyle(.ryco.iconMuted)
                }
              }
              .buttonStyle(.rycoPress)
              .disabled(!state.canRun || runner.isBusy)
              .accessibilityLabel(row.value.accessibilityLabel)
              .accessibilityValue(row.value.detail)
              .accessibilityIdentifier("scripts.script.\(row.value.name)")
            }
          }
        }
        commandForm(state)
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("scripts.page")
  }

  private func commandForm(_ state: ScriptsPageTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(state.texts.command)
        .rycoFont(size: 13, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, .ryco.x2)
      // One field whatever the text's size: two to choose from would lose what is typed into one.
      let layout =
        dynamicTypeSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .trailing, spacing: .ryco.x2))
        : AnyLayout(HStackLayout(spacing: .ryco.x2))
      layout {
        field(state)
        runButton(state)
      }
      Text(state.place)
        .rycoFont(size: 12, lineHeight: 16)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x2)
    }
  }

  private func field(_ state: ScriptsPageTopic.State) -> some View {
    TextField(
      state.texts.commandLabel, text: $command,
      prompt: Text(state.texts.placeholder).foregroundStyle(.ryco.placeholder)
    )
    .textFieldStyle(.plain)
    .rycoMono(.footnote)
    .rycoInputSurface()
    .autocorrectionDisabled()
    .textInputAutocapitalization(.never)
    // Curly quotes and long dashes mean something else to a shell.
    .keyboardType(.asciiCapable)
    .submitLabel(.go)
    .onSubmit { if canRunCommand(state) { startCommand() } }
    .accessibilityLabel(state.texts.commandLabel)
    .accessibilityIdentifier("scripts.command")
  }

  private func runButton(_ state: ScriptsPageTopic.State) -> some View {
    Button(state.texts.run, action: startCommand)
      .buttonStyle(.rycoPrimary(.compact))
      .disabled(!canRunCommand(state))
      .accessibilityIdentifier("scripts.command.run")
  }

  private func canRunCommand(_ state: ScriptsPageTopic.State) -> Bool {
    state.canRun && !runner.isBusy
      && !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private func start(script id: String) { start(scriptId: id, command: nil) }

  private func startCommand() {
    start(scriptId: nil, command: command) { command = "" }
  }

  /// Opens what it prints at once: that is what the person waits for.
  private func start(
    scriptId: String?, command: String?, then done: @escaping @MainActor () -> Void = {}
  ) {
    runner.run(
      ScriptsRunCommand(
        environmentId: environmentId, threadId: threadId, scriptId: scriptId, command: command),
      on: core
    ) { result in
      done()
      shown = Run(id: result.runId)
    }
  }
}

/// Whether a run goes on, ended or failed; its status line says it in words.
struct ScriptRunMark: View {
  let tone: ScriptsRunTone

  var body: some View {
    Group {
      switch tone {
      case .working: ProgressView().controlSize(.small).tint(.ryco.spinner)
      case .ended: RycoSymbol("checkmark", size: 14).foregroundStyle(.ryco.iconMuted)
      case .failed:
        RycoSymbol("exclamationmark.circle", size: 16).foregroundStyle(.ryco.dangerForeground)
      }
    }
    .frame(width: 20, height: 20)
    .accessibilityHidden(true)
  }
}
