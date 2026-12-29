import RycoDesign
import RycoRuntime
import SwiftUI

/// One file's diff, with the way to the files around it.
struct DiffScreen: View {
  let target: ReviewTarget
  let scope: String
  @State private var file: String
  @State private var shared: SharedPatch?

  @Environment(RycoCore.self) private var core

  init(target: ReviewTarget, scope: String, file: String) {
    self.target = target
    self.scope = scope
    _file = State(initialValue: file)
  }

  var body: some View {
    TopicReader(SettingsLookTopic()) { _, look in
      TopicReader(target.file(file, in: scope), isSteady: true) { store, state in
        VStack(spacing: 0) {
          header(state)
          Divider().overlay(Color.ryco.border)
          content(state, diff: store.lists.diff.rows.first?.value.value, wraps: look.wrapsCode)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          Divider().overlay(Color.ryco.border)
          bar(state, wraps: look.wrapsCode)
        }
        .navigationTitle(state.name)
        .toolbar {
          ToolbarItem(placement: .primaryAction) { menu(state, wraps: look.wrapsCode) }
        }
      }
    }
    .navigationTitle((file as NSString).lastPathComponent)
    .sheet(item: $shared) {
      PatchShareSheet(file: $0.url).presentationDetents([.medium, .large])
    }
  }

  private func header(_ state: ReviewFileTopic.State) -> some View {
    HStack(spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(state.path)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundSecondary)
          .lineLimit(2)
          .truncationMode(.head)
        if !state.detail.isEmpty {
          Text(state.detail)
            .rycoFont(.caption)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(2)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      ChangeCounts(additions: state.additions, deletions: state.deletions)
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x2)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("diff.header")
  }

  @ViewBuilder private func content(
    _ state: ReviewFileTopic.State, diff: ReviewDiff?, wraps: Bool
  ) -> some View {
    if let message = state.message {
      ScrollView {
        RycoEmptyState(
          message.title, detail: message.detail, variant: .plain, actionTitle: message.retryLabel
        ) {
          core.send(
            ReviewRetryFileCommand(
              environmentId: target.environmentId, threadId: target.threadId,
              projectId: target.projectId, worktreeId: target.worktreeId, scope: scope,
              file: state.path))
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x10)
      }
      .simultaneousGesture(
        DragGesture(minimumDistance: 30).onEnded { drag in
          let (across, down) = (drag.translation.width, drag.translation.height)
          if abs(across) > 90, abs(across) > abs(down) * 2 { turn(across < 0 ? .next : .previous, state) }
        }
      )
      .accessibilityIdentifier("diff.message")
    } else if let diff {
      DiffView(
        diff: diff, wraps: wraps, labels: state.labels,
        neighbours: DiffNeighbours(
          previous: state.previousFile != nil, next: state.nextFile != nil),
        turn: { turn($0, state) }
      ) { gap in
        core.send(
          ReviewExpandCommand(
            environmentId: target.environmentId, threadId: target.threadId,
            projectId: target.projectId, worktreeId: target.worktreeId, scope: scope,
            file: state.path, gap: gap))
      }
      // A file opens at its top.
      .id(state.path)
    } else {
      ProgressView().tint(.ryco.spinner)
    }
  }

  private func bar(_ state: ReviewFileTopic.State, wraps: Bool) -> some View {
    HStack {
      RycoHeaderIconButton(state.labels.previous, systemImage: "chevron.left") {
        turn(.previous, state)
      }
      .disabled(state.previousFile == nil)
      .opacity(state.previousFile == nil ? 0.35 : 1)
      .accessibilityIdentifier("diff.previous")
      Spacer()
      RycoHeaderIconButton(
        state.labels.wrap, systemImage: "arrow.turn.down.left", isActive: wraps
      ) {
        setWraps(!wraps)
      }
      .accessibilityIdentifier("diff.wrap")
      Spacer()
      RycoHeaderIconButton(state.labels.next, systemImage: "chevron.right") {
        turn(.next, state)
      }
      .disabled(state.nextFile == nil)
      .opacity(state.nextFile == nil ? 0.35 : 1)
      .accessibilityIdentifier("diff.next")
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x1)
  }

  private func menu(_ state: ReviewFileTopic.State, wraps: Bool) -> some View {
    RycoMenu([
      .init(
        id: "wrap", title: state.labels.wrap, systemImage: "arrow.turn.down.left", isOn: wraps),
      .init(
        id: "share", title: state.labels.share, systemImage: "square.and.arrow.up",
        isDisabled: !state.canShare, startsGroup: true),
      .init(id: "path", title: state.labels.copyPath, systemImage: "doc.on.doc"),
    ]) { id in
      switch id {
      case "wrap": setWraps(!wraps)
      case "share": share(state)
      default: UIPasteboard.general.string = state.path
      }
    } label: {
      RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: 36, height: 36)
        .contentShape(.circle)
    }
    .tint(.ryco.icon)
    .accessibilityLabel(state.labels.more)
    .accessibilityIdentifier("diff.menu")
  }

  private func turn(_ direction: DiffDirection, _ state: ReviewFileTopic.State) {
    if let to = direction == .next ? state.nextFile : state.previousFile { file = to }
  }

  private func setWraps(_ wraps: Bool) { core.send(ReviewSetWrapsLinesCommand(wraps: wraps)) }

  private func share(_ state: ReviewFileTopic.State) {
    let command = ReviewPatchCommand(
      environmentId: target.environmentId, threadId: target.threadId, projectId: target.projectId,
      worktreeId: target.worktreeId, scope: scope, file: state.path)
    Task {
      guard let patch = await core.attempt(command) else { return }
      do {
        shared = try await SharedPatch.write(patch.text, named: patch.fileName)
      } catch {
        CoreNotices.shared.say(state.labels.shareFailed, detail: error.localizedDescription)
      }
    }
  }
}

/// A patch as a file, which is what other apps take.
private struct SharedPatch: Identifiable {
  let url: URL
  var id: URL { url }

  @concurrent static func write(_ text: String, named name: String) async throws -> SharedPatch {
    let folder = FileManager.default.temporaryDirectory.appending(path: "patches")
    // One that a sheet left behind goes with the next.
    try? FileManager.default.removeItem(at: folder)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: (name as NSString).lastPathComponent)
    try Data(text.utf8).write(to: url)
    return SharedPatch(url: url)
  }
}

private struct PatchShareSheet: UIViewControllerRepresentable {
  let file: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    // The patch is somebody's source: it does not stay behind.
    controller.completionWithItemsHandler = { [file] _, _, _, _ in
      try? FileManager.default.removeItem(at: file)
    }
    return controller
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
