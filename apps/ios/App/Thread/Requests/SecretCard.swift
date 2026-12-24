import RycoDesign
import RycoRuntime
import SwiftUI

/// A key or password the agent needs. What is typed goes to the machine and is then forgotten
/// here: it is in no state that outlives the card and in no log. A visit to another screen does not
/// end the card, so half a value is still there afterwards.
struct SecretCard: View {
  let request: ThreadSecretRequest
  /// The card the reader types into.
  @Binding var writing: String?

  @Environment(ThreadActions.self) private var actions
  @State private var value = ""
  @FocusState private var isWriting: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CardTitle(request.title, color: .ryco.accentStrong)
      Text(request.heading).rycoFont(.body).padding(.top, .ryco.x2)
      Text(request.purpose).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        .padding(.top, .ryco.x1)
      Text(request.destination).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        .padding(.top, .ryco.x1)
      if let outcome = request.outcome {
        Text(outcome).rycoFont(.footnote, .medium).padding(.top, .ryco.x3)
          .accessibilityIdentifier("thread.secret.outcome")
      } else {
        form
      }
      if let reason = request.disabledReason, request.outcome == nil {
        Text(reason).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
      CardError(text: request.error)
    }
    .rycoPromptCard(.accent)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x1_5)
    .onChange(of: isWriting) {
      if isWriting { writing = request.id } else if writing == request.id { writing = nil }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.secret")
  }

  @ViewBuilder private var form: some View {
    let isLocked = !request.canAnswer || request.sending
    SecureField(
      request.placeholder, text: $value,
      prompt: Text(request.placeholder).foregroundStyle(.ryco.placeholder)
    )
    .textFieldStyle(.plain)
    .rycoMono(.footnote)
    .textInputAutocapitalization(.never)
    .autocorrectionDisabled()
    // Neither filled in from the keychain nor offered to it.
    .textContentType(.init(rawValue: ""))
    .focused($isWriting)
    .submitLabel(.done)
    .onSubmit(send)
    .padding(.horizontal, .ryco.x3)
    .frame(minHeight: 42)
    .rycoSurface(.ryco.input, border: .ryco.inputBorder, radius: .control)
    .disabled(isLocked)
    .padding(.top, .ryco.x3)
    .accessibilityIdentifier("thread.secret.value")
    Text(request.privacyNote).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      .padding(.top, .ryco.x2)
    Button(request.sending ? "Sending…" : "Submit", action: send)
      .buttonStyle(.rycoDecision(isPrimary: true))
      .disabled(isLocked || value.isEmpty)
      .padding(.top, .ryco.x4)
      .accessibilityIdentifier("thread.secret.submit")
      .id(CardAnswer(id: request.id))
    CardPlainButton("Decline") {
      value = ""
      actions.declineSecret(request.id)
    }
    .disabled(isLocked)
  }

  private func send() {
    guard !value.isEmpty, request.canAnswer, !request.sending else { return }
    actions.answerSecret(request.id, value: value)
    value = ""
  }
}
