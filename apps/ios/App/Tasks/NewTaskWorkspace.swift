import RycoDesign
import RycoRuntime
import SwiftUI

/// Where in the project the task works, and on which branch.
struct NewTaskLocationButton: View {
  let formId: String
  let location: NewTaskLocation
  let worktrees: [KeyedRow<NewTaskWorktree>]

  @Environment(\.dynamicTypeSize) private var textSize
  @State private var isOpen = false
  // The sheet's own state would not do: SwiftUI builds its content anew when the phone turns dark
  // or light, and the reader would be back at its first page.
  @State private var choosesSource = false
  @State private var detent = PresentationDetent.medium

  var body: some View {
    Button {
      choosesSource = false
      // The names of a new worktree need the room of the whole sheet.
      detent = location.kind == .newWorktree || textSize.isAccessibilitySize ? .large : .medium
      isOpen = true
    } label: {
      VStack(spacing: .ryco.x0_5) {
        HStack(spacing: .ryco.x1_5) {
          if location.source?.busy == true {
            ProgressView().controlSize(.small).tint(.ryco.spinner)
          } else {
            let isRoot = location.kind == .root && location.source == nil
            RycoSymbol(isRoot ? "folder" : "arrow.triangle.branch", size: 14)
              .foregroundStyle(.ryco.icon)
          }
          // Side by side both would be cut at the largest sizes.
          let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: .ryco.x1_5))
          layout {
            Text(location.label).foregroundStyle(.ryco.foreground)
              .lineLimit(textSize.isAccessibilitySize ? 3 : 1).layoutPriority(1)
            if let branch = location.branch {
              Text(location.kind == .newWorktree ? "from \(branch)" : branch)
                .foregroundStyle(.ryco.foregroundMuted)
                .lineLimit(1)
                .truncationMode(.middle)
            }
          }
          RycoSymbol("chevron.down", size: 10).foregroundStyle(.ryco.iconSubtle)
        }
        .rycoFont(.footnote, .medium)
        // While the worktree is made, the note above the text says so.
        if let source = location.source, !source.busy {
          Text(source.detail)
            .rycoFont(.caption)
            .foregroundStyle(.ryco.foregroundMuted)
            .multilineTextAlignment(.center)
        }
        if let newBranch {
          Text(newBranch)
            .rycoMono(.caption)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(1)
            .truncationMode(.middle)
        }
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x1_5)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.ryco(.card))
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .ryco(.card)))
    .padding(.horizontal, .ryco.x4)
    .disabled(location.source?.busy == true)
    .accessibilityLabel("Workspace: \(location.label)")
    .accessibilityValue(
      location.source?.detail
        ?? [newBranch, location.branch].compactMap(\.self).joined(separator: ", from ")
    )
    .accessibilityIdentifier("newtask.location")
    .sheet(isPresented: $isOpen) {
      NewTaskWorkspaceSheet(
        formId: formId, location: location, worktrees: worktrees,
        detent: $detent, choosesSource: $choosesSource)
    }
  }

  /// The branch the task creates.
  private var newBranch: String? {
    location.kind == .newWorktree && !location.newBranch.isEmpty ? location.newBranch : nil
  }
}

/// The project's checkout, a new worktree or one that is there.
private struct NewTaskWorkspaceSheet: View {
  let formId: String
  let location: NewTaskLocation
  let worktrees: [KeyedRow<NewTaskWorktree>]
  @Binding var detent: PresentationDetent
  /// Not a link in the row: the row changes while the reader looks for a source.
  @Binding var choosesSource: Bool

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          RycoOptionRow(
            "Project root", detail: location.rootDetail,
            isSelected: location.kind == .root && location.source == nil,
            action: { select(.root) }
          ) { icon("folder") }
          .accessibilityIdentifier("newtask.location.root")
          RycoOptionRow(
            "New worktree", detail: "A branch and a folder of its own",
            isSelected: location.kind == .newWorktree, action: { select(.newWorktree) }
          ) { icon("plus.square.on.square") }
          .accessibilityIdentifier("newtask.location.new-worktree")
          if location.kind == .newWorktree { newWorktree }
          if let entry = location.sourceEntry { sourceEntry(entry) }
          if !worktrees.isEmpty {
            Text("Worktrees")
              .rycoFont(.label, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .accessibilityAddTraits(.isHeader)
              .padding(.horizontal, .ryco.x1)
              .padding(.top, .ryco.x3)
            ForEach(worktrees) { row in
              RycoOptionRow(
                row.value.label, detail: row.value.detail,
                isSelected: location.kind == .worktree && location.worktreeId == row.value.id,
                action: { select(.worktree, row.value.id) }
              ) { icon("arrow.triangle.branch") }
              .accessibilityIdentifier("newtask.location.worktree")
            }
          }
        }
        .padding(.ryco.pageInset)
      }
      .scrollDismissesKeyboard(.interactively)
      .screenBackground()
      .navigationTitle("Workspace")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.done) { dismiss() } }
      .navigationDestination(isPresented: $choosesSource) {
        NewTaskSourcePicker(formId: formId) { dismiss() }
      }
    }
    .presentationDetents([.medium, .large], selection: $detent)
    // Pulling a list down reads it again; it does not close the sheet.
    .presentationContentInteraction(.scrolls)
    .presentationDragIndicator(.visible)
  }

  /// The pull request, issue or work item it starts from, and the way to another one.
  private func sourceEntry(_ entry: NewTaskSourceEntry) -> some View {
    Button {
      detent = .large
      choosesSource = true
    } label: {
      HStack(spacing: .ryco.x3) {
        icon("arrow.triangle.pull")
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(location.source?.label ?? entry.title)
            .rycoFont(.body, .bold)
            .foregroundStyle(.ryco.foreground)
          Text(location.source == nil ? entry.detail : entry.title)
            .rycoFont(.label, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .lineLimit(3)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if location.source != nil {
          RycoSymbol("checkmark", size: 16).foregroundStyle(.ryco.icon)
        }
        RycoRowChevron()
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .contentShape(.ryco(.card))
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .ryco(.card)))
    .accessibilityAddTraits(location.source == nil ? [] : .isSelected)
    .accessibilityIdentifier("newtask.location.source")
  }

  private var newWorktree: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      label("New branch name")
      NewTaskTextField(
        "feat/mobile", formId: formId, field: .newBranch, value: location.newBranch
      )
      .accessibilityLabel("New branch name")
      label("From branch").padding(.top, .ryco.x1)
      NewTaskTextField(
        location.basePlaceholder, formId: formId, field: .baseBranch, value: location.baseBranch
      )
      .accessibilityLabel("Base branch")
      Text("Created when you send. Leave the source empty to use the current checkout.")
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x1)
    }
    .textInputAutocapitalization(.never)
    .autocorrectionDisabled()
    .padding(.top, .ryco.x1)
  }

  private func label(_ text: String) -> some View {
    Text(text)
      .rycoFont(.footnote)
      .foregroundStyle(.ryco.foregroundMuted)
      .padding(.horizontal, .ryco.x1)
  }

  private func icon(_ name: String) -> some View {
    RycoSymbol(name, size: 20).foregroundStyle(.ryco.icon).frame(width: 24)
  }

  /// A place that needs nothing more closes the sheet; a new worktree has names to give.
  private func select(_ kind: NewTaskLocationKind, _ worktreeId: String? = nil) {
    core.send(NewTaskSelectLocationCommand(formId: formId, kind: kind, worktreeId: worktreeId))
    if kind == .newWorktree { detent = .large } else { dismiss() }
  }
}
