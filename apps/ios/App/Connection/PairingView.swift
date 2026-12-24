import Observation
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

  func pair() async {
    guard !isPairing else { return }
    isPairing = true
    defer { isPairing = false }
    error = nil
    do {
      _ = try await core.run(ConnectionPairCommand(link: link, label: ""))
      link = ""
    } catch {
      self.error = error.message
    }
  }
}

struct PairingView: View {
  @Bindable var pairing: PairingModel

  var body: some View {
    Form {
      Section {
        TextField("Pairing link", text: $pairing.link)
          .keyboardType(.URL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.go)
          .onSubmit(pair)
          .accessibilityIdentifier("pairing.link")
      } footer: {
        if let error = pairing.error {
          Text(error)
            .foregroundStyle(.red)
            .accessibilityIdentifier("pairing.error")
        }
      }
      Button(pairing.isPairing ? "Pairing…" : "Pair", action: pair)
        .disabled(pairing.isPairing || pairing.link.isEmpty)
        .accessibilityIdentifier("pairing.submit")
    }
    .navigationTitle("Pair with a node")
  }

  private func pair() {
    Task { await pairing.pair() }
  }
}
