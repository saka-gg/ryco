import RycoDesign
import RycoRuntime
import SwiftUI

/// Pairs one more machine: a form and a scanner, and the question the core asks before this phone
/// connects anywhere it was only told about.
struct AddMachineScreen: View {
  /// The saved machine to pair again.
  var repairs: String?

  var body: some View {
    TopicReader(ConnectionPairingTopic(repairEnvironmentId: repairs)) { _, state in
      AddMachineContent(state: state)
    }
  }
}

private struct AddMachineContent: View {
  @Environment(\.connectionTexts) private var texts
  let state: ConnectionPairingTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(AppModel.self) private var model
  @Environment(Router.self) private var router
  @State private var form: PairingForm.Fields
  /// The form's own Pair is running: the form stays and says so.
  @State private var isPairingTyped = false

  init(state: ConnectionPairingTopic.State) {
    self.state = state
    _form = State(initialValue: .init(method: state.initialMethod, host: state.initialHost))
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        if let prompt = state.prompt, !isPairingTyped {
          PairingQuestion(
            prompt: prompt, state: state,
            confirm: { run(ConnectionConfirmPairingCommand(promptId: prompt.id)) },
            cancel: { cancel(prompt.id) })
        } else {
          PairingForm(
            state: state, fields: $form, isPairing: isPairingTyped,
            scanned: { link in
              core.send(
                ConnectionReviewPairingCommand(link: link, source: .scanned),
                orSay: texts.readFailed)
            },
            pair: pairTyped)
        }
      }
      .padding(.ryco.pageInset)
      .padding(.bottom, .ryco.x6)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .scrollDismissesKeyboard(.interactively)
    .onDisappear {
      // Leaving is a no. A pairing the machine already granted still lands, and shows in Machines.
      guard !router.isAddingMachine else { return }
      cancel(state.prompt?.id)
    }
  }

  private func pairTyped() {
    isPairingTyped = true
    switch form.method {
    case .url: run(ConnectionPairCommand(link: form.link, label: ""))
    case .lan, .tailscale: run(ConnectionPairWithCodeCommand(host: form.host, code: form.code))
    }
  }

  /// What went wrong or has to be answered is in the topic, not in this command's error.
  private func run(_ command: some BridgeCommand) {
    Task {
      let isPaired =
        await core.attempt(command, orSay: texts.pairFailed, failureIsShown: true) != nil
      isPairingTyped = false
      // The first machine opens the workspace, which closes this too. The person may also have
      // left meanwhile.
      if isPaired, model.gate.state?.status == .unlocked, router.isAddingMachine { router.close() }
    }
  }

  private func cancel(_ prompt: String?) {
    core.send(ConnectionCancelPairingCommand(promptId: prompt), orSay: texts.cancelFailed)
  }
}

/// The question, with the host as the largest thing on screen: it is all that tells a machine
/// from somebody else's.
private struct PairingQuestion: View {
  @Environment(\.connectionTexts) private var texts
  let prompt: ConnectionPairingPrompt
  let state: ConnectionPairingTopic.State
  let confirm: () -> Void
  let cancel: () -> Void

  private var isConnecting: Bool { state.step == .connecting }

  var body: some View {
    Text(prompt.title)
      .rycoFont(.title, .bold)
      .foregroundStyle(.ryco.foreground)
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("pairing.question")
    VStack(alignment: .leading, spacing: .ryco.x3) {
      if let previous = prompt.previousAddress {
        address(texts.previous, previous, id: "pairing.previous-address")
          .foregroundStyle(.ryco.foregroundMuted)
        Divider().overlay(.ryco.borderSubtle)
        address(texts.replacement, prompt.address, id: "pairing.address")
          .foregroundStyle(.ryco.foreground)
      } else {
        Text(prompt.host)
          .rycoMono(.headline, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityIdentifier("pairing.host")
        address(texts.address, prompt.address, id: "pairing.address")
          .foregroundStyle(.ryco.foregroundMuted)
      }
      Text(prompt.reach)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .rycoCard()
    Text(prompt.detail)
      .rycoFont(.body)
      .foregroundStyle(.ryco.foregroundMuted)
      .accessibilityIdentifier("pairing.detail")
    PairingMessages(state: state)
    VStack(spacing: .ryco.x3) {
      Button(action: confirm) {
        HStack(spacing: .ryco.x2) {
          if isConnecting { ProgressView().tint(.ryco.primaryForeground) }
          Text(prompt.confirmLabel)
        }
      }
      .buttonStyle(.rycoPrimary(.large))
      .disabled(isConnecting)
      .accessibilityIdentifier("pairing.confirm")
      Button(texts.cancel, action: cancel)
        .buttonStyle(.rycoQuiet)
        .disabled(!state.canCancel)
        .accessibilityIdentifier("pairing.cancel")
    }
    .padding(.top, .ryco.x1)
  }

  private func address(_ title: String, _ value: String, id: String) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(title)
        .rycoFont(.caption, .medium)
        .foregroundStyle(.ryco.foregroundTertiary)
      Text(value)
        .rycoMono(.footnote)
        .accessibilityIdentifier(id)
    }
  }
}

private struct PairingMessages: View {
  let state: ConnectionPairingTopic.State

  var body: some View {
    if let error = state.error {
      RycoErrorBanner(error).accessibilityIdentifier("pairing.error")
    }
    if let notice = state.notice {
      Text(notice)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.warning)
        .accessibilityIdentifier("pairing.notice")
    }
  }
}

/// The ways to enter a machine by hand, and the scanner.
private struct PairingForm: View {
  @Environment(\.connectionTexts) private var texts
  struct Fields {
    var method: ConnectionPairingMethodId
    var link = ""
    var host: String
    var code = ""

    var isComplete: Bool {
      func isFilled(_ text: String) -> Bool { !text.trimmingCharacters(in: .whitespaces).isEmpty }
      return method == .url ? isFilled(link) : isFilled(host) && isFilled(code)
    }
  }

  let state: ConnectionPairingTopic.State
  @Binding var fields: Fields
  let isPairing: Bool
  let scanned: (String) -> Void
  let pair: () -> Void

  @State private var isScanning = false
  @FocusState private var isCodeFocused: Bool

  var body: some View {
    Text(state.intro)
      .rycoFont(.body, leading: .normal)
      .foregroundStyle(.ryco.foregroundMuted)
    PairingMessages(state: state)
    PairingScanner(isScanning: $isScanning, scanned: scanned)
      .disabled(isPairing)
    LabeledDivider {
      Text(texts.typeInstead)
        .rycoFont(.label, .bold)
        .textCase(.uppercase)
        .foregroundStyle(.ryco.foregroundTertiary)
    }
    VStack(spacing: .ryco.x2) {
      ForEach(state.methods, id: \.id) { method in
        PairingMethodRow(method: method, isSelected: method.id == fields.method) {
          fields.method = method.id
        }
      }
    }
    .disabled(isPairing)
    VStack(alignment: .leading, spacing: .ryco.x3) {
      switch fields.method {
      case .url:
        field(texts.pairingURL, "ryco://pair?host=…#token=…", $fields.link, id: "pairing.link")
          .keyboardType(.URL)
          .submitLabel(.go)
          .onSubmit(submit)
      case .lan, .tailscale:
        let isLAN = fields.method == .lan
        field(
          isLAN ? texts.lanHost : texts.tailscaleHost,
          isLAN ? "macbook.local:44342" : "studio.example.ts.net:44342", $fields.host,
          id: "pairing.host-field"
        )
        .keyboardType(.URL)
        .submitLabel(.next)
        .onSubmit { isCodeFocused = true }
        field(texts.code, texts.codeHint, $fields.code, id: "pairing.code")
          .focused($isCodeFocused)
          .submitLabel(.go)
          .onSubmit(submit)
      }
    }
    .disabled(isPairing)
    Button(isPairing ? texts.pairing : texts.pair, action: submit)
      .buttonStyle(.rycoPrimary(.large))
      .disabled(isPairing || !fields.isComplete)
      .accessibilityIdentifier("pairing.submit")
  }

  private func submit() {
    guard fields.isComplete, !isPairing else { return }
    isScanning = false
    pair()
  }

  private func field(
    _ title: String, _ prompt: String, _ text: Binding<String>, id: String
  ) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(title)
        .rycoFont(.footnote, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x1)
        .accessibilityHidden(true)
      TextField(title, text: text, prompt: Text(prompt).foregroundStyle(.ryco.placeholder))
        .textFieldStyle(.plain)
        .rycoMono(.footnote)
        .foregroundStyle(.ryco.foreground)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .frame(minHeight: 56)
        .rycoSurface(.ryco.card, border: .ryco.border)
        .accessibilityIdentifier(id)
    }
  }
}

private struct PairingMethodRow: View {
  let method: ConnectionPairingMethod
  let isSelected: Bool
  let select: () -> Void

  var body: some View {
    Button(action: select) {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(method.title)
            .rycoFont(.body, .bold)
            .foregroundStyle(.ryco.foreground)
          Text(method.detail)
            .rycoFont(.label, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        Circle()
          .strokeBorder(isSelected ? .ryco.accent : .ryco.border, lineWidth: isSelected ? 6 : 1.5)
          .frame(width: 20, height: 20)
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 64)
      .rycoSurface(
        isSelected ? .ryco.accentBg : .ryco.card, border: isSelected ? .ryco.accent : .ryco.border
      )
      .contentShape(.ryco(.card))
    }
    .buttonStyle(.rycoPress)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    .accessibilityIdentifier("pairing.method.\(method.id.rawValue)")
  }
}
