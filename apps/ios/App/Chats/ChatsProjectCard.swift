import RycoDesign
import RycoRuntime
import SwiftUI

/// A project of the "By project" list.
struct ChatsProjectCard: View {
  let row: KeyedRow<ChatsProjectRow>

  var body: some View {
    let project = row.value
    RouteLink(
      ProjectRoute(environmentId: project.icon.environmentId, projectId: project.icon.projectId)
    ) {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        HStack(spacing: .ryco.x2_5) {
          ProjectIconView(icon: project.icon, size: 24)
          Text(project.title)
            .rycoFont(size: 16, lineHeight: 21, .medium)
            .foregroundStyle(.ryco.foreground)
            .multilineTextAlignment(.leading)
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
          RycoSymbol("chevron.right", size: 13).foregroundStyle(.ryco.iconSubtle)
        }
        Text(project.path)
          .rycoMono(.caption)
          .foregroundStyle(.ryco.foregroundTertiary)
          .lineLimit(1)
          .truncationMode(.middle)
        RycoFlow(spacing: .ryco.x3, lineSpacing: .ryco.x1_5) {
          count(project.worktrees, glyph: .gitFork)
          count(project.tasks, glyph: .messages)
          ForEach(project.machines, id: \.id, content: machine)
        }
      }
    }
    .buttonStyle(.rycoCard)
    .padding(.horizontal, .ryco.listInset)
    .padding(.bottom, .ryco.x2)
    .accessibilityLabel(project.accessibilityLabel)
    .accessibilityIdentifier("chats.project.\(project.icon.projectId)")
  }

  private func count(_ text: String, glyph: RycoGlyph) -> some View {
    HStack(spacing: .ryco.x1) {
      RycoGlyphIcon(glyph, size: 13).foregroundStyle(.ryco.iconSubtle)
      Text(text).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
    }
  }

  private func machine(_ machine: ChatsProjectMachine) -> some View {
    HStack(spacing: .ryco.x1) {
      RycoMachineIcon(.init(machine.kind), size: 12)
      Text(machine.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
        .atMost(width: 140)
      ForEach(machine.notes, id: \.self) { note in
        Text("· \(note)").foregroundStyle(.ryco.foregroundTertiary)
      }
    }
    .rycoFont(.caption)
  }
}

struct AddProjectButton: View {
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x2) {
        RycoSymbol("plus", size: 17)
        Text("Add project").rycoFont(.footnote, .bold)
      }
      .foregroundStyle(.ryco.primaryForeground)
      .frame(maxWidth: .infinity)
      .frame(height: 48)
      .background(.ryco.primary, in: .capsule)
      .contentShape(.capsule)
    }
    .buttonStyle(.rycoPress(opacity: 0.8))
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x3)
    .accessibilityIdentifier("chats.add-project")
  }
}
