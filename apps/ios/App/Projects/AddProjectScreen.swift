import RycoDesign
import RycoRuntime
import SwiftUI

/// Makes a folder that is on a machine already into a project.
struct AddProjectScreen: View {
  var body: some View {
    TopicReader(ProjectsAddTopic()) { _, state in
      if state.machines.isEmpty {
        RycoCenteredContent {
          RycoEmptyState(state.noMachine.title, detail: state.noMachine.detail, variant: .plain)
        }
      } else {
        AddProjectForm(state: state)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .screenBackground()
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct AddProjectForm: View {
  let state: ProjectsAddTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var chosenMachineId: String?
  @State private var place: Place?
  @State private var shown: ProjectsBrowseCommand.Result?
  @State private var failure: String?
  @State private var isLoading = false
  @State private var isAdding = false
  @State private var filter = ""
  @State private var typesPath = false
  @State private var typedPath = ""

  /// What to list; nil is the machine's own starting folder.
  private struct Place: Hashable {
    var machineId: String
    var path: String?
    var attempt = 0
  }

  private var texts: ProjectsAddTexts { state.texts }

  /// The chosen machine, as long as it is there.
  private var machineId: String? {
    state.machines.first { $0.id == chosenMachineId }?.id
      ?? state.firstMachineId ?? state.machines.first?.id
  }

  private var folders: [ProjectsFolder] {
    let folders = shown?.folders ?? []
    return filter.isEmpty
      ? folders : folders.filter { $0.name.localizedCaseInsensitiveContains(filter) }
  }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        top
        if let failure {
          RycoEmptyState(
            failure, detail: place?.path ?? "", variant: .plain, actionTitle: texts.retry
          ) { place?.attempt += 1 }
          .padding(.vertical, .ryco.x6)
        }
        if let shown {
          if let parent = shown.parent {
            row(texts.up, symbol: "arrow.up", id: "up") { go(to: parent) }
          }
          ForEach(folders, id: \.path) { folder in
            row(folder.name, symbol: "folder", id: folder.name) { go(to: folder.path) }
          }
          if folders.isEmpty {
            Text(shown.folders.isEmpty ? texts.noFolders : texts.noMatches)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.ryco.pageInset)
          }
        }
      }
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.immediately)
    .accessibilityIdentifier("addProject.list")
    .overlay(alignment: .top) { if isLoading || isAdding { RycoLoadingStrip() } }
    .safeAreaInset(edge: .bottom) { addBar }
    .navigationTitle(texts.title)
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button(texts.typePath, systemImage: "keyboard") {
          typedPath = shown?.path ?? ""
          typesPath = true
        }
        .tint(.ryco.icon)
        .accessibilityIdentifier("addProject.typePath")
      }
    }
    .rycoAlert(texts.typePath, isPresented: $typesPath) {
      TextField("~/", text: $typedPath)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      Button(texts.go) { if !typedPath.isEmpty { go(to: typedPath) } }
      Button(texts.cancel, role: .cancel) {}
    }
    .onChange(of: machineId, initial: true) {
      // The machine that is listed may go and come back.
      guard let machineId, place?.machineId != machineId else { return }
      shown = nil
      place = Place(machineId: machineId)
    }
    .task(id: place) { await load() }
  }

  private var top: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text(texts.intro).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      if state.machines.count > 1 {
        RycoMachinePicker(
          state.machines.map(RycoMachine.init),
          selection: Binding { machineId } set: { chosenMachineId = $0 },
          title: texts.title, allowsAll: false, allStatus: "", allDetail: ""
        ) {
          router.open(ConnectionsRoute())
        }
        .accessibilityIdentifier("addProject.machine")
      }
      if let shown {
        Text(shown.label)
          .rycoMono(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityIdentifier("addProject.path")
        RycoSearchField(texts.filter, text: $filter, clearLabel: texts.clearFilter)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .accessibilityIdentifier("addProject.filter")
      }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.top, .ryco.x3)
    .padding(.bottom, .ryco.x2)
  }

  private func row(
    _ title: String, symbol: String, id: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: .ryco.x3) {
        RycoSymbol(symbol, size: 15).foregroundStyle(.ryco.iconMuted).frame(width: 20)
        Text(title)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        RycoRowChevron()
      }
      .padding(.horizontal, .ryco.pageInset)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.8, fill: .ryco.subtle, in: .rect))
    .disabled(isAdding)
    .accessibilityIdentifier("addProject.folder.\(id)")
  }

  @ViewBuilder private var addBar: some View {
    if let shown {
      Button(shown.addLabel) { add(shown) }
        .buttonStyle(.rycoPrimary)
        .disabled(isAdding || isLoading)
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x3)
        .frame(maxWidth: .infinity)
        .background(Color.ryco.screen.ignoresSafeArea(edges: .bottom))
        .accessibilityIdentifier("addProject.add")
    }
  }

  // MARK: Actions

  private func go(to path: String) {
    guard let machineId else { return }
    place = Place(machineId: machineId, path: path)
  }

  private func load() async {
    guard let place else { return }
    isLoading = true
    failure = nil
    defer { if self.place == place { isLoading = false } }
    do throws(CommandError<ProjectsBrowseCommand.Failure>) {
      let answer = try await core.run(
        ProjectsBrowseCommand(environmentId: place.machineId, path: place.path))
      guard self.place == place else { return }
      shown = answer
      filter = ""
    } catch {
      if case .cancelled = error { return }
      if self.place == place { failure = error.message }
    }
  }

  private func add(_ folder: ProjectsBrowseCommand.Result) {
    guard let machineId = place?.machineId, !isAdding else { return }
    isAdding = true
    Task {
      defer { isAdding = false }
      let answer = await core.attempt(
        ProjectsAddFolderCommand(environmentId: machineId, path: folder.path))
      guard let answer else { return }
      router.openOverSheets(
        ProjectRoute(environmentId: machineId, projectId: answer.projectId))
    }
  }
}

extension RycoMachine {
  fileprivate init(_ machine: ProjectsAddMachine) {
    self.init(
      id: machine.id, name: machine.label,
      kind: RycoMachineKind(rawValue: machine.kind.rawValue) ?? .desktop,
      kindName: machine.detail, tone: RycoMachineTone(machine.tone), state: machine.status)
  }
}

extension RycoMachineTone {
  fileprivate init(_ tone: ProjectsMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
