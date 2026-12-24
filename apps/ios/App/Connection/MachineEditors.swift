import RycoDesign
import RycoRuntime
import SwiftUI

/// Changes the name this phone shows.
struct RenameMachineSheet: View {
  let environmentId: String
  @State var name: String

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  @State private var error: String?
  @FocusState private var isFocused: Bool

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: .ryco.x5) {
        Text(
          "Choose the name shown on this device. The machine and its credentials do not change."
        )
        .rycoFont(.body)
        .foregroundStyle(.ryco.foregroundMuted)
        RycoTextField("Machine name", text: $name)
          .focused($isFocused)
          .submitLabel(.done)
          .onSubmit(save)
          .accessibilityIdentifier("machine.name-field")
        if let error { RycoErrorBanner(error) }
        Button("Save", action: save)
          .buttonStyle(.rycoPrimary(.large))
          .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityIdentifier("machine.save-name")
      }
      .padding(.ryco.pageInset)
      .frame(maxHeight: .infinity, alignment: .top)
      .screenBackground()
      .navigationTitle("Rename machine")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
    }
    .onAppear { isFocused = true }
  }

  private func save() {
    Task {
      do throws(CommandError<ConnectionRenameCommand.Failure>) {
        _ = try await core.run(ConnectionRenameCommand(environmentId: environmentId, label: name))
        dismiss()
      } catch {
        self.error = error.message
      }
    }
  }
}

/// Chooses the machine's icon, which its other clients show too.
struct MachineIconSheet: View {
  let environmentId: String
  let page: ConnectionMachinePage
  let choices: [ConnectionIconChoice]

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  @State private var isSaving = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x3) {
          Text("Shown across mobile, desktop, and web.")
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
          if let error { RycoErrorBanner(error) }
          VStack(spacing: 0) {
            ForEach(choices, id: \.label) { choice in
              row(choice).overlay(alignment: .top) {
                if choice != choices.first { MachineDivider(inset: 54) }
              }
            }
          }
          .background(.ryco.card)
          .clipShape(.ryco(.card))
        }
        .padding(.ryco.pageInset)
      }
      .screenBackground()
      .navigationTitle("\(page.label) · Device icon")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
  }

  private func row(_ choice: ConnectionIconChoice) -> some View {
    let isSelected = choice.kind == page.icon
    return Button {
      save(choice.kind)
    } label: {
      HStack(spacing: .ryco.x3) {
        Group {
          if let kind = choice.kind.flatMap({ RycoMachineKind(rawValue: $0.rawValue) }) {
            RycoMachineIcon(kind, size: 22)
          } else {
            RycoSymbol("wand.and.stars", size: 22)
          }
        }
        .foregroundStyle(.ryco.icon)
        .frame(width: 26)
        Text(choice.label)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .frame(maxWidth: .infinity, alignment: .leading)
        if isSelected {
          RycoSymbol("checkmark", size: 17, weight: .semibold)
            .foregroundStyle(.ryco.machineManage)
        }
      }
      .padding(.horizontal, .ryco.x4)
      .frame(minHeight: 50)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .disabled(isSaving)
    .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    .accessibilityIdentifier("machine.icon.\(choice.kind?.rawValue ?? "automatic")")
  }

  private func save(_ kind: ConnectionMachineKind?) {
    isSaving = true
    Task {
      defer { isSaving = false }
      do throws(CommandError<ConnectionSetMachineIconCommand.Failure>) {
        _ = try await core.run(
          ConnectionSetMachineIconCommand(environmentId: environmentId, kind: kind))
        dismiss()
      } catch {
        self.error = error.message
      }
    }
  }
}
