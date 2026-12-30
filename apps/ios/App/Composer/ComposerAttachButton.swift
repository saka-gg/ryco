import RycoDesign
import SwiftUI

/// The paperclip and its menu.
struct ComposerAttachButton: View {
  let model: ComposerModel

  @State private var isOpen = false
  /// Opens once the menu is gone: two presentations cannot overlap.
  @State private var next: String?
  @State private var source: AttachmentSource?

  var body: some View {
    let isEnabled = model.chat.state?.controlsEnabled ?? false
    let freeSlots = model.draft.state?.freeSlots ?? 0
    Button {
      isOpen = true
    } label: {
      RycoSymbol("paperclip", size: 15)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 24, height: 24)
        .composerHitArea(leading: 18, trailing: 2)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .circle))
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel("Add context")
    .accessibilityIdentifier("composer.attach")
    .rycoPopover(isPresented: $isOpen, width: 240, arrowEdge: .bottom) {
      RycoMenuPanel(actions(hasRoom: freeSlots > 0), title: "Attach") { next = $0 }
        .onDisappear(perform: open)
    }
    .attachmentPicker(
      source: $source, freeSlots: freeSlots,
      acceptsFiles: model.draft.state?.acceptsFiles == true, onPick: model.attach)
  }

  private func actions(hasRoom: Bool) -> [RycoMenuAction] {
    AttachmentSource.actions(isDisabled: !hasRoom) + [
      RycoMenuAction(id: "command", title: "Commands", systemImage: "slash.circle"),
      RycoMenuAction(id: "mention", title: "Mention a file", systemImage: "at"),
    ]
  }

  private func open() {
    defer { next = nil }
    switch next {
    case "command": model.field.insertTrigger("/")
    case "mention": model.field.insertTrigger("@")
    default: source = next.flatMap(AttachmentSource.init)
    }
  }
}

extension ComposerModel {
  func attachFiles(_ files: [URL]) { attach(files.map(Picked.file)) }
}
