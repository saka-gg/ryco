import RycoDesign
import RycoRuntime
import SwiftUI

/// Signs a provider's account in on its machine: the machine runs the provider's own login, and
/// this shows what to do with it. Closing the sheet, or leaving for the browser, does not end it.
struct ProviderSignInView: View {
  let topic: SettingsSignInTopic

  @Environment(RycoCore.self) private var core

  var body: some View {
    TopicReader(topic) { store, state in
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x4) {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(state.title).rycoFont(.headline, .bold).foregroundStyle(.ryco.foreground)
              .accessibilityAddTraits(.isHeader)
            Text(state.subtitle).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
          if let message = state.message { SignInNote(message, isBusy: state.isWorking) }
          if let code = state.code { SignInCode(code: code) }
          if let terminal = state.terminal {
            SignInTerminal(
              terminal: terminal, output: store.lists.output.rows.first?.value.text ?? ""
            ) { run(.send, $0) }
          }
          if let expiresIn = state.expiresIn {
            HStack(spacing: .ryco.x1) {
              Text("Expires in").rycoFont(.footnote)
              Text(expiresIn).rycoMono(.footnote)
            }
            .foregroundStyle(.ryco.foregroundMuted)
            .accessibilityElement(children: .combine)
          }
          if let error = state.error { RycoErrorBanner(error) }
          if let cancel = state.cancel {
            Button(cancel.label) { run(.cancel) }
              .buttonStyle(.rycoQuiet)
              .disabled(!cancel.isEnabled || cancel.isBusy)
              .accessibilityIdentifier("settings.sign-in.cancel")
          }
          if let start = state.start {
            Button(start.label) { run(.start) }
              .buttonStyle(.rycoPrimary(.large))
              .disabled(!start.isEnabled || start.isBusy)
              .accessibilityIdentifier("settings.sign-in.start")
          }
          if let footer = state.footer { SignInNote(footer) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x4)
      }
      .scrollDismissesKeyboard(.interactively)
      .accessibilityIdentifier("settings.sign-in")
    }
  }

  private func run(_ action: SettingsSignInAction, _ text: String = "") {
    core.send(
      SettingsRunSignInCommand(
        environmentId: topic.environmentId, instanceId: topic.instanceId, action: action,
        text: text))
  }
}

private struct SignInNote: View {
  let text: String
  let isBusy: Bool

  init(_ text: String, isBusy: Bool = false) {
    self.text = text
    self.isBusy = isBusy
  }

  var body: some View {
    HStack(spacing: .ryco.x2) {
      if isBusy { ProgressView().controlSize(.small).tint(.ryco.spinner) }
      Text(text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

/// A code to enter on the provider's page.
private struct SignInCode: View {
  let code: SettingsSignInCode

  @Environment(\.openURL) private var openURL
  @State private var isCopied = false
  @State private var openFailed = false

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text("Open \(Text(verbatim: code.url).monospaced()) and enter this code:")
        .foregroundStyle(.ryco.foreground)
        .textSelection(.enabled)
      Text(verbatim: code.code)
        .kerning(2.4)
        .rycoMono(.largeTitle)
        .foregroundStyle(.ryco.foreground)
        .textSelection(.enabled)
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .rycoSurface(.ryco.card, border: .ryco.border)
        .accessibilityLabel("Sign-in code \(code.code)")
      HStack(spacing: .ryco.x2) {
        Button(isCopied ? "Copied" : "Copy") {
          copyText(code.code)
          isCopied = true
        }
        .buttonStyle(.rycoQuiet)
        .fixedSize()
        if code.opens, let url = URL(string: code.url) {
          Button("Open sign-in page") {
            openFailed = false
            openURL(url) { openFailed = !$0 }
          }
          .buttonStyle(.rycoPrimary(.large))
        }
      }
      if openFailed {
        RycoErrorBanner(
          "Could not open the sign-in page. Open the address above in a browser and enter the code.")
      }
    }
    .onChange(of: code.code) { isCopied = false }
  }
}

/// The login's own text, the page it asks to open, and a line to answer its prompts with.
private struct SignInTerminal: View {
  let terminal: SettingsSignInTerminal
  let output: String
  let send: (String) -> Void

  @Environment(\.openURL) private var openURL
  @State private var reply = ""
  @State private var outputHeight: CGFloat = 0
  @State private var openFailed = false

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      ScrollView {
        Text(verbatim: output.isEmpty ? terminal.placeholder : output)
          .rycoMono(.label)
          .foregroundStyle(.ryco.foreground)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.ryco.x3)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { outputHeight = $0 }
      }
      .defaultScrollAnchor(.bottom)
      .frame(height: min(outputHeight, 320))
      .rycoSurface(.ryco.card, border: .ryco.border)
      .accessibilityLabel("Sign-in output")
      if let link = terminal.link, let url = URL(string: link) {
        Button("Open link") {
          openFailed = false
          openURL(url) { openFailed = !$0 }
        }
        .buttonStyle(.rycoPrimary(.large))
        if openFailed { RycoErrorBanner("Could not open \(link).") }
      }
      HStack(spacing: .ryco.x2) {
        RycoTextField("Type a reply, then Return", text: $reply)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .submitLabel(.send)
          .onSubmit(answer)
          .accessibilityLabel("Reply to the sign-in")
        Button("Send", action: answer).buttonStyle(.rycoQuiet).fixedSize()
          .accessibilityLabel("Send reply")
      }
    }
  }

  /// An empty line is an answer too: many prompts take Return for yes.
  private func answer() {
    send(reply)
    reply = ""
  }
}
