import RycoDesign
import RycoRuntime
import SwiftUI

/// How the account signs in, its devices, and what can be done about them.
struct HubAccountDetails: View {
  let state: HubAccountTopic.State

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: .ryco.x3) {
        if let error = state.error {
          RycoErrorBanner(error).accessibilityIdentifier("account.error")
        }
        ForEach(state.messages, id: \.self) { message in
          Text(message)
            .rycoFont(.footnote, leading: .relaxed)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        if let label = state.retryLabel {
          Button(label) { core.send(HubRefreshAccountCommand(), orSay: label) }
            .buttonStyle(.rycoPrimary(.large))
            .accessibilityIdentifier("account.refresh")
        }
        if let recovery = state.recoveryCodes { codes(recovery) }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      ForEach(state.sections, id: \.id) { HubAccountGroup(section: $0, words: state.words) }
    }
  }

  private func codes(_ recovery: HubRecoveryCodes) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(state.words.codesTitle)
          .rycoFont(.headline, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        Text(state.words.codesNote)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      ForEach(recovery.codes, id: \.self) { code in
        Text(code)
          .font(.system(.body, design: .monospaced))
          .foregroundStyle(.ryco.foreground)
      }
      .privacySensitive()
      Button(state.words.copyCodes) { copyText(recovery.codes.joined(separator: "\n")) }
        .rycoFont(.body, .medium)
        .foregroundStyle(.ryco.foreground)
        .frame(minHeight: 44)
        .accessibilityIdentifier("account.codes.copy")
      Button(recovery.label) { core.send(HubDismissRecoveryCodesCommand(), orSay: recovery.label) }
        .buttonStyle(.rycoPrimary(.large))
        .accessibilityIdentifier("account.codes.saved")
    }
    .padding(.ryco.x4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.ryco.card)
    .clipShape(.ryco(.card))
  }
}

/// One way to sign in, or the devices, with its actions.
struct HubAccountGroup: View {
  let section: HubAccountSection
  let words: HubAccountWords

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var opened: String?
  @State private var removing: HubAccountItem?
  @State private var renaming: HubAccountItem?

  var body: some View {
    MachineGroup(title: section.title, footer: section.footnote) {
      if let status = section.status {
        MachineRowLabel(title: words.status) { MachineValue(status) }
          .accessibilityElement(children: .combine)
      }
      if let empty = section.empty {
        Text(empty)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.ryco.x4)
      }
      ForEach(section.items, id: \.id) { row($0) }
      ForEach(section.rows, id: \.id) { row in
        Button {
          core.send(HubOpenAccountPromptCommand(row: row.id), orSay: row.label)
        } label: {
          Text(row.label)
            .rycoFont(size: 15.5)
            .foregroundStyle(row.destructive ? .ryco.dangerForeground : .ryco.foreground)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .padding(.horizontal, .ryco.x4)
            .contentShape(.rect)
            .opacity(row.isEnabled ? 1 : 0.4)
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .disabled(!row.isEnabled)
        .accessibilityIdentifier("account.row.\(row.id)")
      }
    }
    .rycoAlert(
      removing?.remove?.confirm?.title ?? "",
      isPresented: Binding {
        removing != nil
      } set: {
        if !$0 { removing = nil }
      },
      presenting: removing
    ) { item in
      Button(item.remove?.confirm?.confirmLabel ?? "", role: .destructive) { remove(item) }
      Button(words.cancel, role: .cancel) {}
    } message: { item in
      Text(item.remove?.confirm?.message ?? "")
    }
    .sheet(item: $renaming) { item in
      if let rename = item.rename {
        NavigationStack {
          HubDeviceRename(item: item, rename: rename, saveLabel: words.save)
            .navigationBarTitleDisplayMode(.inline)
            .screenBackground()
        }
      }
    }
  }

  private func row(_ item: HubAccountItem) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: 2) {
          Text(item.title).rycoFont(size: 15.5).foregroundStyle(.ryco.foreground)
          Text(item.detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          if textSize.isAccessibilitySize, let status = item.status { RycoStatusPill(status) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if !textSize.isAccessibilitySize, let status = item.status { RycoStatusPill(status) }
        if hasMenu(item) { menu(item) }
      }
      if opened == item.id {
        ForEach(item.facts, id: \.label) { fact in
          VStack(alignment: .leading, spacing: 2) {
            Text(fact.label).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            Text(fact.value)
              .font(.system(.footnote, design: fact.isFingerprint ? .monospaced : .default))
              .foregroundStyle(.ryco.foreground)
              .textSelection(.enabled)
          }
          .accessibilityElement(children: .combine)
        }
      }
    }
    .padding(.leading, .ryco.x4)
    // The menu brings a margin of its own.
    .padding(.trailing, hasMenu(item) ? .ryco.x2 : .ryco.x4)
    .padding(.vertical, .ryco.x2)
    .accessibilityIdentifier("account.item.\(item.id)")
  }

  private func hasMenu(_ item: HubAccountItem) -> Bool {
    item.rename != nil || item.remove != nil || !item.facts.isEmpty
  }

  private func menu(_ item: HubAccountItem) -> some View {
    Menu {
      if !item.facts.isEmpty {
        Button(opened == item.id ? words.hideDetails : words.showDetails) {
          opened = opened == item.id ? nil : item.id
        }
      }
      if let rename = item.rename {
        Button(rename.label) { renaming = item }.disabled(!rename.isEnabled)
      }
      if let remove = item.remove {
        Button(remove.label, role: .destructive) {
          if remove.confirm == nil { self.remove(item) } else { removing = item }
        }
        .disabled(!remove.isEnabled)
      }
    } label: {
      RycoSymbol("ellipsis", size: 16, weight: .semibold)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(width: 44, height: 44)
        .contentShape(.rect)
    }
    .accessibilityLabel("\(words.options) \(item.title)")
  }

  private func remove(_ item: HubAccountItem) {
    core.send(HubRemoveAccountItemCommand(item: item.id), orSay: item.remove?.label ?? "")
  }
}

extension HubAccountItem: Identifiable {}

extension RycoStatusPill {
  init(_ status: HubAccountStatus) {
    self.init(HubStatus(label: status.label, tone: status.tone, text: status.label))
  }
}

/// Another name for a device on the account.
private struct HubDeviceRename: View {
  let item: HubAccountItem
  let rename: HubAccountItemRename
  let saveLabel: String

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  @State private var name = ""
  @State private var isBusy = false
  @State private var error: String?

  private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        Text(rename.message)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
        RycoTextField(item.title, text: $name)
          .accessibilityIdentifier("account.rename.name")
        if let error { RycoErrorBanner(error) }
        Button(saveLabel) { save() }
          .buttonStyle(.rycoPrimary(.large))
          .disabled(trimmed.isEmpty || trimmed.utf16.count > rename.maxLength || isBusy)
          .accessibilityIdentifier("account.rename.save")
      }
      .padding(.ryco.pageInset)
    }
    .navigationTitle(rename.title)
    .toolbar { RycoDismissButton(.cancel) { dismiss() } }
    .presentationDetents([.medium, .large])
    .onAppear { name = item.title }
  }

  private func save() {
    guard !isBusy else { return }
    isBusy = true
    error = nil
    Task {
      do throws(CommandError<HubRenameAccountItemCommand.Failure>) {
        _ = try await core.run(HubRenameAccountItemCommand(item: item.id, label: trimmed))
        dismiss()
      } catch {
        self.error = error.message
      }
      isBusy = false
    }
  }
}
