import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI
import UIKit

/// The files of a chat's or a project's folder: a tree that loads as it is opened, a search by
/// name, and the files looked at last.
struct FileBrowserScreen: View {
  let place: FilePlace

  @Environment(RycoCore.self) private var core
  @State private var query = ""

  private var topic: FilesBrowserTopic {
    FilesBrowserTopic(
      environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId)
  }

  var body: some View {
    TopicReader(topic) { store, state in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          FileBrowserTop(state: state, query: $query)
          if !store.lists.recent.rows.isEmpty, !state.searching {
            FileListHeading(title: state.texts.recent)
            ForEach(store.lists.recent.rows) { row in
              FileRecentRow(file: row.value, place: place, texts: state.texts)
            }
            FileListHeading(title: state.texts.all)
          }
          ForEach(store.lists.rows.rows) { row in
            FileTreeRow(row: row.value, place: place, texts: state.texts)
          }
          if let message = state.message {
            RycoEmptyState(
              message.title, detail: message.detail, variant: .plain, actionTitle: message.retry
            ) {
              Task { await refresh() }
            }
            .padding(.vertical, .ryco.x10)
          }
          if let footer = state.footer {
            Text(footer)
              .rycoFont(.caption)
              .foregroundStyle(.ryco.foregroundTertiary)
              .padding(.horizontal, .ryco.pageInset)
              .padding(.vertical, .ryco.x3)
          }
        }
        .padding(.bottom, .ryco.x10)
      }
      .scrollDismissesKeyboard(.immediately)
      .refreshable { await refresh() }
      .overlay(alignment: .top) {
        if state.loading || state.searchBusy { RycoLoadingStrip() }
      }
      .navigationTitle(state.texts.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if state.canCollapse {
          ToolbarItem(placement: .primaryAction) {
            Button {
              core.send(
                FilesCollapseAllCommand(
                  environmentId: place.environmentId, threadId: place.threadId,
                  projectId: place.projectId))
            } label: {
              Image(systemName: "arrow.down.right.and.arrow.up.left")
            }
            .tint(.ryco.icon)
            .accessibilityLabel(state.texts.collapseAll)
            .accessibilityIdentifier("files.collapse")
          }
        }
      }
      .accessibilityIdentifier("files.list")
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .screenBackground()
    // The core drops the answers of a query that is no longer the last one.
    .onChange(of: query) { search(query) }
    // The core keeps one search per folder: another screen's may still be there.
    .onAppear { search(query) }
  }

  private func search(_ query: String) {
    core.send(
      FilesSearchCommand(
        environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId,
        query: query))
  }

  private func refresh() async {
    await core.attempt(
      FilesRefreshCommand(
        environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId,
        path: nil))
  }
}

private struct FileBrowserTop: View {
  let state: FilesBrowserTopic.State
  @Binding var query: String

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      RycoSearchField(
        state.texts.search, text: $query, clearLabel: state.texts.clearSearch
      )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .accessibilityIdentifier("files.search")
      Text(state.location)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundTertiary)
        .lineLimit(2)
        .truncationMode(.middle)
        .padding(.horizontal, .ryco.x1)
      if let notice = state.notice {
        Text(notice).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x1)
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x3)
    .padding(.bottom, .ryco.x2)
  }
}

private struct FileListHeading: View {
  let title: String

  var body: some View {
    Text(title)
      .rycoFont(.footnote, .medium)
      .foregroundStyle(.ryco.foregroundMuted)
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x1)
      .accessibilityAddTraits(.isHeader)
  }
}

private struct FileTreeRow: View {
  let row: FilesRow
  let place: FilePlace
  let texts: FilesBrowserTexts

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  /// Deep folders keep room for their names.
  private var indent: CGFloat { CGFloat(min(row.depth, 10)) * 16 }

  var body: some View {
    Button(action: open) {
      HStack(spacing: .ryco.x2) {
        RycoSymbol("chevron.right", size: 11, weight: .semibold)
          .foregroundStyle(.ryco.iconSubtle)
          .rotationEffect(.degrees(row.isExpanded ? 90 : 0))
          .opacity(row.isFolder ? 1 : 0)
          .frame(width: 14)
        if row.isFolder {
          RycoSymbol(row.isExpanded ? "folder.fill" : "folder", size: 15)
            .foregroundStyle(.ryco.iconMuted)
            .frame(width: 20)
        } else {
          RycoFileIcon(path: row.id, size: 17).frame(width: 20)
        }
        VStack(alignment: .leading, spacing: 1) {
          RycoWholeWords(name) { $0.rycoFont(.body) }
            .foregroundStyle(.ryco.foreground)
            .lineLimit(2)
            .truncationMode(.middle)
          if let folder = row.folder {
            Text(folder)
              .rycoFont(.caption)
              .foregroundStyle(.ryco.foregroundTertiary)
              .lineLimit(1)
              .truncationMode(.head)
          }
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .padding(.vertical, .ryco.x1_5)
      .padding(.leading, .ryco.listInset + indent)
      .padding(.trailing, .ryco.listInset)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.8, fill: .ryco.subtle, in: .rect))
    .contextMenu {
      FileRowMenu(path: row.id, isFolder: row.isFolder, place: place, texts: texts)
    }
    .tint(.ryco.icon)
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
    .accessibilityLabel(row.accessibilityLabel)
    .accessibilityValue(row.accessibilityValue)
    .accessibilityIdentifier("files.row.\(row.id)")
  }

  /// The name with the letters the search found standing out.
  private var name: AttributedString {
    var name = AttributedString(row.name)
    for match in row.matches {
      let range = NSRange(location: match.start, length: match.length)
      guard let place = Range(range, in: row.name), let found = Range(place, in: name) else {
        continue
      }
      name[found].foregroundColor = .ryco.accent
    }
    return name
  }

  private func open() {
    guard row.isFolder else { return router.open(place.route(to: row.id)) }
    core.send(
      FilesToggleFolderCommand(
        environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId,
        path: row.id))
  }
}

private struct FileRecentRow: View {
  let file: FilesRecent
  let place: FilePlace
  let texts: FilesBrowserTexts

  var body: some View {
    RouteLink(place.route(to: file.path)) {
      HStack(spacing: .ryco.x3) {
        RycoFileIcon(path: file.path, size: 17).frame(width: 20)
        Text(file.name).rycoFont(.body).foregroundStyle(.ryco.foreground)
          .lineLimit(1).truncationMode(.middle).layoutPriority(1)
        Text(file.folder).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
          .lineLimit(1).truncationMode(.head)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, .ryco.pageInset)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 0.8, fill: .ryco.subtle, in: .rect))
    .contextMenu { FileRowMenu(path: file.path, isFolder: false, place: place, texts: texts) }
    .tint(.ryco.icon)
    .accessibilityLabel(file.accessibilityLabel)
    .accessibilityIdentifier("files.recent.\(file.path)")
  }
}

private struct FileRowMenu: View {
  let path: String
  let isFolder: Bool
  let place: FilePlace
  let texts: FilesBrowserTexts

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    RycoMenuItems([
      .init(id: "mention", title: texts.mention, systemImage: "at"),
      .init(id: "copy", title: texts.copyPath, systemImage: "doc.on.doc"),
    ]) { id in
      if id == "mention" { return place.mention(path, core: core, router: router) }
      UIPasteboard.general.string = path
      AccessibilityNotification.Announcement(texts.copied).post()
    }
  }
}
