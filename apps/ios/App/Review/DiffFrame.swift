import RycoDesign
import RycoRuntime
import SwiftUI

// What stands around the lines of a file, in a review and in a pull request.

/// The file's path, what happened to it and how much, with `accessory` at the end.
struct DiffHeader<Accessory: View>: View {
  let path: String
  let detail: String
  let additions: Int?
  let deletions: Int?
  @ViewBuilder var accessory: Accessory

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x1))
      : AnyLayout(HStackLayout(spacing: .ryco.x3))
    layout {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(path)
            .rycoFont(.footnote, .medium)
            .foregroundStyle(.ryco.foregroundSecondary)
            .lineLimit(2)
            .truncationMode(.head)
          if !detail.isEmpty {
            Text(detail)
              .rycoFont(.caption)
              .foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(2)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        ChangeCounts(additions: additions, deletions: deletions)
      }
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("diff.header")
      accessory
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x2)
  }
}

extension DiffHeader where Accessory == EmptyView {
  init(path: String, detail: String, additions: Int?, deletions: Int?) {
    self.init(path: path, detail: detail, additions: additions, deletions: deletions) {}
  }
}

/// The way to the files around this one, with `middle` between the arrows.
struct DiffTurns<Middle: View>: View {
  let labels: DiffLabels
  let neighbours: DiffNeighbours
  let turn: (DiffDirection) -> Void
  @ViewBuilder let middle: Middle

  var body: some View {
    HStack {
      arrow(labels.previous, "chevron.left", isOn: neighbours.previous, id: "diff.previous") {
        turn(.previous)
      }
      Spacer(minLength: .ryco.x2)
      middle
      Spacer(minLength: .ryco.x2)
      arrow(labels.next, "chevron.right", isOn: neighbours.next, id: "diff.next") { turn(.next) }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x1)
  }

  private func arrow(
    _ label: String, _ symbol: String, isOn: Bool, id: String, action: @escaping () -> Void
  ) -> some View {
    RycoHeaderIconButton(label, systemImage: symbol, action: action)
      .disabled(!isOn)
      .opacity(isOn ? 1 : 0.35)
      .accessibilityIdentifier(id)
  }
}

extension View {
  /// A drag across, where there are no lines to pull past their edge.
  func turnsDiff(_ turn: @escaping (DiffDirection) -> Void) -> some View {
    simultaneousGesture(
      DragGesture(minimumDistance: 30).onEnded { drag in
        let (across, down) = (drag.translation.width, drag.translation.height)
        if abs(across) > 90, abs(across) > abs(down) * 2 { turn(across < 0 ? .next : .previous) }
      })
  }
}

/// Find, how the lines look, share and copy, and what else a screen has.
struct DiffMenu: View {
  let labels: DiffLabels
  let path: String
  let look: SettingsLookTopic.State
  /// Nil while there are no lines.
  let find: (() -> Void)?
  /// The patch as a file for another app; nil while there is none.
  let patch: (@MainActor () async -> (name: String, text: String)?)?
  var more: [RycoMenuAction] = []
  var act: (String) -> Void = { _ in }

  @Environment(RycoCore.self) private var core
  @State private var shared: SharedPatch?

  var body: some View {
    RycoMenu(
      [
        .init(
          id: "find", title: labels.find, systemImage: "magnifyingglass", isDisabled: find == nil),
        .init(
          id: "wrap", title: labels.wrap, systemImage: "arrow.turn.down.left",
          isOn: look.wrapsCode, startsGroup: true),
        .init(
          id: "whitespace", title: labels.hideWhitespace, systemImage: "space",
          isOn: look.hidesWhitespace),
        .init(
          id: "share", title: labels.share, systemImage: "square.and.arrow.up",
          isDisabled: patch == nil, startsGroup: true),
        .init(id: "path", title: labels.copyPath, systemImage: "doc.on.doc"),
      ] + more
    ) { id in
      switch id {
      case "find": find?()
      case "wrap": core.send(ReviewSetWrapsLinesCommand(wraps: !look.wrapsCode))
      case "whitespace":
        core.send(ReviewSetHidesWhitespaceCommand(hides: !look.hidesWhitespace))
      case "share": share()
      case "path": UIPasteboard.general.string = path
      default: act(id)
      }
    } label: {
      RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: 36, height: 36)
        .contentShape(.circle)
    }
    .tint(.ryco.icon)
    .accessibilityLabel(labels.more)
    .accessibilityIdentifier("diff.menu")
    .sheet(item: $shared) {
      PatchShareSheet(file: $0.url).presentationDetents([.medium, .large])
    }
  }

  private func share() {
    guard let patch else { return }
    Task {
      guard let patch = await patch() else { return }
      do {
        shared = try await SharedPatch.write(patch.text, named: patch.name)
      } catch {
        CoreNotices.shared.say(labels.shareFailed, detail: error.localizedDescription)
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
