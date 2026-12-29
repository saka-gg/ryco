import RycoDesign
import RycoRuntime
import SwiftUI

extension HubAccountPrompt: Identifiable {}

/// The one question every change to the account goes through. What it says, whether it may start and
/// what came of it is the core's; what is typed stays here and is handed over, never read back.
struct HubAccountPromptView: View {
  let prompt: HubAccountPrompt

  @Environment(RycoCore.self) private var core
  @State private var texts: [String: String] = [:]
  @FocusState private var focused: String?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        Text(prompt.message)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityIdentifier("account.prompt.message")
        if let notice = prompt.notice { RycoWarningCard(notice) }
        if let setup = prompt.setup { authenticator(setup) }
        ForEach(prompt.fields, id: \.id) { field($0) }
        if let error = prompt.error {
          RycoErrorBanner(error).accessibilityIdentifier("account.prompt.error")
        }
        if let submit = prompt.submit {
          Button(submit.label, role: submit.destructive ? .destructive : nil) { send() }
            .buttonStyle(.rycoPrimary(.large))
            .disabled(!submit.isEnabled)
            .accessibilityIdentifier("account.prompt.submit")
        }
        if let label = prompt.cancelLabel {
          HStack(spacing: .ryco.x3) {
            ProgressView()
            Button(label) { dismiss() }
              .rycoFont(.body, .medium)
              .foregroundStyle(.ryco.foreground)
              .frame(minHeight: 44)
              .accessibilityIdentifier("account.prompt.stop")
          }
          .frame(maxWidth: .infinity)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.pageInset)
    }
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle(prompt.title)
    .toolbar {
      // Longer titles than these sheets have room for beside their button.
      ToolbarItem(placement: .principal) {
        RycoBarLabel(prompt.title)
          .fontWeight(.heavy)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
          .accessibilityAddTraits(.isHeader)
      }
      ToolbarItem(placement: .cancellationAction) {
        Button { dismiss() } label: { RycoBarLabel(prompt.dismissLabel) }
          .disabled(prompt.busy)
          .accessibilityIdentifier("account.prompt.dismiss")
      }
    }
    .presentationDetents([.large])
    .interactiveDismissDisabled(prompt.busy)
    .onChange(of: prompt.clears) {
      for field in prompt.fields where field.isEmpty { texts[field.id] = "" }
    }
  }

  /// The code and the key are the same secret; it is gone with the question.
  private func authenticator(_ setup: HubAuthenticatorSetup) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let code = setup.code {
        RycoQRCode(code)
          .accessibilityLabel(setup.codeLabel)
          .accessibilityIdentifier("account.prompt.code")
          .privacySensitive()
          .frame(maxWidth: .infinity)
          .padding(.bottom, .ryco.x2)
      } else {
        Text(setup.noCode)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.bottom, .ryco.x2)
          .accessibilityIdentifier("account.prompt.no-code")
      }
      Text(setup.keyLabel).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
      Text(setup.key)
        .font(.system(.body, design: .monospaced))
        .foregroundStyle(.ryco.foreground)
        .privacySensitive()
        .accessibilityIdentifier("account.prompt.key")
      Button(setup.copyLabel) { copyText(setup.key) }
        .rycoFont(.body, .medium)
        .foregroundStyle(.ryco.foreground)
        .frame(minHeight: 44)
        .accessibilityIdentifier("account.prompt.copy-key")
    }
  }

  private func field(_ field: HubAccountField) -> some View {
    let text = Binding {
      texts[field.id] ?? ""
    } set: { next in
      guard next != texts[field.id] ?? "" else { return }
      texts[field.id] = next
      core.send(
        HubEditAccountPromptCommand(prompt: prompt.id, texts: entered), orSay: prompt.title)
    }
    return VStack(alignment: .leading, spacing: .ryco.x1_5) {
      Text(field.label)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityHidden(true)
      Group {
        if field.isSecret {
          SecureField(
            field.placeholder, text: text,
            prompt: Text(field.placeholder).foregroundStyle(.ryco.placeholder)
          )
          .textFieldStyle(.plain)
          .rycoInputSurface()
        } else {
          RycoTextField(field.placeholder, text: text)
            .keyboardType(keyboard(field.keyboard))
        }
      }
      // Cut after it changed: a text field keeps showing what its binding refuses.
      .onChange(of: texts[field.id]) { _, next in
        guard let next, next.count > field.maxLength else { return }
        texts[field.id] = String(next.prefix(field.maxLength))
      }
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .focused($focused, equals: field.id)
      .disabled(prompt.busy)
      .accessibilityLabel(field.label)
      .accessibilityIdentifier("account.prompt.\(field.id)")
    }
  }

  private var entered: [HubAccountText] {
    prompt.fields.map { .init(id: $0.id, text: String((texts[$0.id] ?? "").prefix($0.maxLength))) }
  }

  private func keyboard(_ kind: HubAccountKeyboard) -> UIKeyboardType {
    switch kind {
    case .emailAddress: .emailAddress
    case .numberPad: .numberPad
    default: .default
    }
  }

  private func send() {
    focused = nil
    core.send(
      HubSubmitAccountPromptCommand(prompt: prompt.id, texts: entered), orSay: prompt.title)
  }

  private func dismiss() {
    core.send(HubDismissAccountPromptCommand(prompt: prompt.id), orSay: prompt.title)
  }
}
