import RycoDesign
import RycoRuntime
import SwiftUI
import UIKit

/// A project: where it lives, what its chats do, and the ways into its files and pull requests.
struct ProjectScreen: View {
  let environmentId: String
  let projectId: String

  var body: some View {
    TopicReader(ProjectsPageTopic(environmentId: environmentId, projectId: projectId)) {
      store, state in
      if let missing = state.missing {
        RycoCenteredContent {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
        }
      } else if state.loading {
        ProgressView().tint(.ryco.spinner)
      } else {
        ProjectPage(
          environmentId: environmentId, projectId: projectId, state: state,
          chats: store.lists.chats)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .screenBackground()
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct ProjectPage: View {
  let environmentId: String
  let projectId: String
  let state: ProjectsPageTopic.State
  let chats: KeyedList<ProjectsChat>

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var isRenaming = false
  @State private var newTitle = ""
  @State private var isRemoving = false
  /// As it was when the question came up: what is confirmed is what was read.
  @State private var removal: ProjectsRemoval?
  @State private var isBusy = false

  private var texts: ProjectsPageTexts { state.texts }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        heading
        if let notice = state.notice {
          Text(notice)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.horizontal, .ryco.pageInset)
            .padding(.bottom, .ryco.x3)
        }
        actions.padding(.horizontal, .ryco.listInset)
        Text(texts.chats)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.pageInset)
          .padding(.top, .ryco.x6)
          .padding(.bottom, .ryco.x1)
          .accessibilityAddTraits(.isHeader)
        ForEach(chats.rows) { ProjectChatRow(environmentId: environmentId, chat: $0.value) }
        if let empty = state.noChats {
          RycoEmptyState(empty.title, detail: empty.detail, variant: .plain)
            .padding(.vertical, .ryco.x6)
        }
      }
      .padding(.bottom, .ryco.x10)
    }
    .accessibilityIdentifier("project.page")
    .navigationTitle(state.title)
    .overlay(alignment: .top) { if isBusy { RycoLoadingStrip() } }
    .toolbar { ToolbarItem(placement: .primaryAction) { menu } }
    .rycoAlert(texts.rename, isPresented: $isRenaming) {
      TextField(texts.name, text: $newTitle)
      Button(texts.save, action: rename)
      Button(texts.cancel, role: .cancel) {}
    }
    .rycoAlert(removal?.title ?? "", isPresented: $isRemoving) {
      Button(texts.remove, role: .destructive, action: remove)
      Button(texts.cancel, role: .cancel) {}
    } message: {
      Text(removal?.detail ?? "")
    }
  }

  private var heading: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      ProjectIconView(icon: ChatsProjectIcon(state.icon), size: 44)
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(state.title)
          .rycoFont(.title, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        Text(state.path)
          .rycoMono(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          .textSelection(.enabled)
        if let branch = state.branch {
          Label(branch, systemImage: "arrow.triangle.branch")
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        Text("\(state.machine) · \(state.summary)")
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundTertiary)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x4)
  }

  private var actions: some View {
    RycoListSection(hasSymbols: true) {
      link(
        texts.newChat, "square.and.pencil", id: "newChat",
        to: NewTaskRoute(environmentId: environmentId, projectId: projectId))
      link(
        texts.browseFiles, "folder", id: "files",
        to: ProjectExplorerRoute(environmentId: environmentId, projectId: projectId))
      link(
        texts.pullRequests, "arrow.triangle.pull", id: "pullRequests",
        to: ProjectPullRequestsRoute(environmentId: environmentId, projectId: projectId))
      if state.notesAvailable {
        link(
          texts.notes, "note.text", id: "notes",
          to: ProjectNotesRoute(environmentId: environmentId, projectId: projectId))
      }
      link(
        texts.copyProject, "macbook.and.iphone", id: "copyProject",
        to: CopyProjectRoute(environmentId: environmentId, projectId: projectId))
    }
  }

  private func link(
    _ title: String, _ symbol: String, id: String, to route: any AppRoute
  ) -> some View {
    RouteLink(route) { RycoListRow(title, symbol: symbol) { RycoRowChevron() } }
      .buttonStyle(.rycoPress(opacity: 0.8, fill: .ryco.subtle, in: .rect))
      .accessibilityIdentifier("project.\(id)")
  }

  // MARK: Menu

  private var menu: some View {
    RycoMenu([
      .init(id: "copy", title: texts.copyPath, systemImage: "doc.on.doc"),
      .init(
        id: "rename", title: texts.rename, systemImage: "pencil",
        isDisabled: !state.canChange || isBusy),
      .init(
        id: "remove", title: texts.remove, systemImage: "trash", role: .destructive,
        isDisabled: !state.canChange || isBusy, startsGroup: true),
    ]) { id in
      switch id {
      case "copy":
        UIPasteboard.general.string = state.fullPath
        AccessibilityNotification.Announcement(texts.copied).post()
      case "rename":
        newTitle = state.title
        isRenaming = true
      case "remove":
        removal = state.removal
        isRemoving = true
      default: break
      }
    } label: {
      RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.circle)
    }
    .tint(.ryco.icon)
    .accessibilityLabel(texts.more)
    .accessibilityIdentifier("project.menu")
  }

  private func rename() {
    run(
      ProjectsRenameCommand(environmentId: environmentId, projectId: projectId, title: newTitle)
    ) {}
  }

  private func remove() {
    guard let removal else { return }
    run(
      ProjectsRemoveCommand(
        environmentId: environmentId, projectId: projectId, chats: removal.chats)
    ) {
      router.close(.project)
    }
  }

  private func run<Command: BridgeCommand>(
    _ command: Command, then done: @escaping @MainActor () -> Void
  ) {
    guard !isBusy else { return }
    isBusy = true
    Task {
      defer { isBusy = false }
      if await core.attempt(command) != nil { done() }
    }
  }
}

private struct ProjectChatRow: View {
  let environmentId: String
  let chat: ProjectsChat

  private var tone: Color {
    switch chat.tone {
    case .working: .ryco.primary
    case .attention: .ryco.warning
    case .error: .ryco.danger
    case .quiet: .ryco.foregroundTertiary
    }
  }

  var body: some View {
    RouteLink(ThreadRoute(environmentId: environmentId, threadId: chat.threadId)) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
          Text(chat.title)
            .rycoFont(.body, .medium)
            .foregroundStyle(.ryco.foreground)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          Spacer(minLength: .ryco.x2)
          Text(chat.time).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
        }
        if chat.status != nil || chat.workspace != nil {
          HStack(spacing: .ryco.x2) {
            if let status = chat.status { Text(status).foregroundStyle(tone) }
            if let workspace = chat.workspace {
              Text(workspace).foregroundStyle(.ryco.foregroundTertiary).truncationMode(.middle)
            }
          }
          .rycoFont(.caption)
          .lineLimit(1)
        }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x2)
      .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget, alignment: .leading)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.8, fill: .ryco.subtle, in: .rect))
    .accessibilityLabel(chat.accessibilityLabel)
    .accessibilityIdentifier("project.chat.\(chat.threadId)")
  }
}

extension ChatsProjectIcon {
  init(_ icon: ProjectsIcon) {
    self.init(
      environmentId: icon.environmentId, projectId: icon.projectId, revision: icon.revision,
      readable: icon.readable)
  }
}
