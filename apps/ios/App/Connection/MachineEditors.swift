import RycoDesign
import RycoRuntime
import SwiftUI

/// Changes a machine's name.
struct RenameMachineSheet: View {
  @Environment(\.connectionTexts) private var texts
  let explanation: String
  @State var name: String
  /// Answers with what went wrong, or nil.
  let save: (String) async -> String?

  @Environment(\.dismiss) private var dismiss
  @State private var error: String?
  @FocusState private var isFocused: Bool

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: .ryco.x5) {
        Text(explanation)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foregroundMuted)
        RycoTextField(texts.machineName, text: $name)
          .focused($isFocused)
          .submitLabel(.done)
          .onSubmit(submit)
          .accessibilityIdentifier("machine.name-field")
        if let error { RycoErrorBanner(error) }
        Button(texts.save, action: submit)
          .buttonStyle(.rycoPrimary(.large))
          .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityIdentifier("machine.save-name")
      }
      .padding(.ryco.pageInset)
      .frame(maxHeight: .infinity, alignment: .top)
      .screenBackground()
      .navigationTitle(texts.rename)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.cancel) { dismiss() } }
    }
    .onAppear { isFocused = true }
  }

  private func submit() {
    Task {
      error = await save(name)
      if error == nil { dismiss() }
    }
  }
}

/// Chooses the machine's icon, which its other clients show too.
struct MachineIconSheet: View {
  @Environment(\.connectionTexts) private var texts
  let machine: String
  let current: ConnectionMachineKind?
  let choices: [ConnectionIconChoice]
  /// Answers with what went wrong, or nil.
  let save: (ConnectionMachineKind?) async -> String?

  @Environment(\.dismiss) private var dismiss
  @State private var isSaving = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x3) {
          Text(texts.iconHint)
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
      .navigationTitle("\(machine) · \(texts.deviceIcon)")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.cancel) { dismiss() } }
    }
    .presentationDetents([.medium, .large])
  }

  private func row(_ choice: ConnectionIconChoice) -> some View {
    let isSelected = choice.kind == current
    return Button {
      choose(choice.kind)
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

  private func choose(_ kind: ConnectionMachineKind?) {
    isSaving = true
    Task {
      error = await save(kind)
      isSaving = false
      if error == nil { dismiss() }
    }
  }
}

extension RycoCore {
  /// Runs a sheet's command and answers with what went wrong, or nil.
  func problem<Command: BridgeCommand>(running command: Command) async -> String? {
    do throws(CommandError<Command.Failure>) {
      _ = try await run(command)
      return nil
    } catch {
      return error.message
    }
  }
}
