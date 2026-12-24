import Observation
import RycoDesign
import RycoRuntime
import SwiftUI

@MainActor @Observable final class PairingModel {
  var link = ""
  private(set) var isPairing = false
  private(set) var error: String?

  @ObservationIgnored private let core: RycoCore

  init(core: RycoCore) {
    self.core = core
  }

  func pair(link: String) async {
    self.link = link
    await pair()
  }

  /// Whether a machine was added.
  @discardableResult func pair() async -> Bool {
    guard !isPairing else { return false }
    isPairing = true
    defer { isPairing = false }
    error = nil
    do {
      _ = try await core.run(ConnectionPairCommand(link: link, label: ""))
      link = ""
      return true
    } catch {
      self.error = error.message
      return false
    }
  }
}

/// Pairs one more machine, from Machines or a pairing link.
struct AddMachineScreen: View {
  @Environment(Router.self) private var router
  @State private var isOnScreen = false

  var body: some View {
    ScrollView {
      // Pairing can take longer than the person stays here.
      PairingForm { if isOnScreen { router.close() } }.padding(.ryco.pageInset)
    }
    .onAppear { isOnScreen = true }
    .onDisappear { isOnScreen = false }
  }
}

/// The pairing link and what came of it.
struct PairingForm: View {
  var onPaired: () -> Void = {}

  @Environment(AppModel.self) private var model

  var body: some View {
    @Bindable var pairing = model.pairing
    VStack(alignment: .leading, spacing: .ryco.x4) {
      Text("Create a pairing link on the machine and paste it here.")
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
      RycoTextField("Pairing link", text: $pairing.link)
        .keyboardType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .submitLabel(.go)
        .onSubmit(pair)
        .accessibilityIdentifier("pairing.link")
      if let error = pairing.error {
        RycoErrorBanner(error)
          .accessibilityIdentifier("pairing.error")
      }
      Button(pairing.isPairing ? "Pairing…" : "Pair", action: pair)
        .buttonStyle(.rycoPrimary)
        .disabled(pairing.isPairing || pairing.link.isEmpty)
        .accessibilityIdentifier("pairing.submit")
    }
  }

  private func pair() {
    Task { if await model.pairing.pair() { onPaired() } }
  }
}
