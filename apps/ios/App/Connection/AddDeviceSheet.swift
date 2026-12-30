import RycoDesign
import RycoRuntime
import SwiftUI

/// Pairs another device with a machine this phone owns: a one-time code as a QR code, a link and
/// letters to type.
struct AddDeviceSheet: View {
  @Environment(\.connectionTexts) private var texts
  let environmentId: String
  let close: () -> Void

  @Environment(RycoCore.self) private var core

  var body: some View {
    NavigationStack {
      // The choice of address stays here: another topic for it would redraw the sheet.
      TopicReader(
        ConnectionDeviceCodeTopic(environmentId: environmentId, endpointId: nil)
      ) { _, state in
        AddDeviceContent(environmentId: environmentId, state: state, close: close)
      }
      .frame(maxHeight: .infinity)
      .screenBackground()
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.done, action: close) }
    }
    .task {
      await core.attempt(
        ConnectionCreateDeviceCodeCommand(environmentId: environmentId, label: ""),
        orSay: texts.createFailed, failureIsShown: true)
    }
    .onDisappear {
      core.send(
        ConnectionCloseDeviceCodeCommand(environmentId: environmentId),
        orSay: texts.codeMayWork)
    }
  }
}

private struct AddDeviceContent: View {
  @Environment(\.connectionTexts) private var texts
  let environmentId: String
  let state: ConnectionDeviceCodeTopic.State
  let close: () -> Void

  private enum Device: Hashable { case phone, computer }

  /// Which code, for which address: the code is read again when either changes.
  private struct Shown: Hashable {
    let codeId: String?
    let endpointId: String?
  }

  @Environment(RycoCore.self) private var core
  @State private var device = Device.phone
  @State private var chosenEndpointId: String?
  @State private var name = ""
  @State private var usedName = ""
  @State private var read: (shown: Shown, code: ConnectionReadDeviceCodeCommand.Result)?

  private var endpointId: String? { chosenEndpointId ?? state.selectedEndpointId }
  private var shown: Shown { Shown(codeId: state.codeId, endpointId: endpointId) }
  /// Nothing until the code on screen is read: another one would be withdrawn or lead elsewhere.
  private var code: ConnectionReadDeviceCodeCommand.Result? {
    read?.shown == shown ? read?.code : nil
  }
  private var isBusy: Bool { state.step == .creating }
  private var isLive: Bool { state.step == .live }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        Text(state.title)
          .rycoFont(.headline, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        Text(state.detail)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
        if state.step == .joined {
          Button(texts.another) { create("") }.buttonStyle(.rycoQuiet)
          Button(texts.done, action: close).buttonStyle(.rycoPrimary(.large))
        } else if state.reachable {
          RycoSegmentedControl(
            [
              RycoChoice(texts.phone, value: Device.phone),
              RycoChoice(texts.computer, value: Device.computer),
            ], selection: $device)
          endpoints
          card
          if let code, isLive { sharing(code) }
          if state.codeId != nil, let error = state.error { RycoErrorBanner(error) }
          naming
        }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x2)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.interactively)
    .task(id: shown) {
      let wanted = shown
      guard wanted.codeId != nil else { return }
      let code = await core.attempt(
        ConnectionReadDeviceCodeCommand(
          environmentId: environmentId, endpointId: wanted.endpointId),
        orSay: texts.showFailed)
      if let code, !Task.isCancelled { read = (wanted, code) }
    }
  }

  @ViewBuilder private var endpoints: some View {
    if !state.choices.isEmpty {
      VStack(alignment: .leading, spacing: .ryco.x1_5) {
        Text(texts.reach)
          .rycoFont(.label, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
        ForEach(state.choices, id: \.id) { choice in
          let isSelected = choice.id == endpointId
          Button {
            chosenEndpointId = choice.id
          } label: {
            HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
              Text(choice.label)
                .rycoFont(.footnote, .medium)
                .foregroundStyle(isSelected ? .ryco.foreground : .ryco.foregroundMuted)
              Text(choice.hint)
                .rycoFont(.label)
                .foregroundStyle(.ryco.foregroundTertiary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, .ryco.x3)
            .padding(.vertical, .ryco.x2_5)
            .frame(minHeight: 44)
            .rycoSurface(
              isSelected ? .ryco.card : .clear,
              border: isSelected ? .ryco.foregroundMuted : .ryco.border, radius: .control
            )
            .contentShape(.ryco(.control))
          }
          .buttonStyle(.rycoPress)
          .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        }
      }
    }
  }

  private var card: some View {
    ZStack {
      if let code, state.codeId != nil {
        codeView(code)
          .opacity(isLive ? 1 : 0.1)
          .accessibilityHidden(!isLive)
      } else if let error = state.error {
        VStack(spacing: .ryco.x3) {
          Text(error)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.dangerForeground)
          Button(texts.retry) { create(usedName) }.buttonStyle(.rycoRowAction)
        }
      } else {
        HStack(spacing: .ryco.x2) {
          ProgressView().tint(.ryco.spinner)
          Text(texts.creating)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
        }
      }
      if state.step == .dead {
        VStack(spacing: .ryco.x1_5) {
          Text(state.deadTitle ?? "")
            .rycoFont(.body, .bold)
            .foregroundStyle(.ryco.foreground)
          Text(state.deadHint ?? "")
            .rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x2)
          Button(texts.newCode) { create(usedName) }.buttonStyle(.rycoRowAction)
        }
      }
    }
    .multilineTextAlignment(.center)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x5)
    .frame(maxWidth: .infinity, minHeight: 256)
    .rycoSurface(.ryco.card, border: .ryco.border)
  }

  @ViewBuilder private func codeView(_ code: ConnectionReadDeviceCodeCommand.Result) -> some View {
    switch device {
    case .phone:
      if let link = code.qrLink {
        RycoQRCode(link).accessibilityIdentifier("add-device.qr")
      } else {
        Text(texts.noQR)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: 240)
      }
    case .computer:
      VStack(spacing: .ryco.x3) {
        Text(texts.code)
          .rycoFont(.caption, .bold)
          .textCase(.uppercase)
          .foregroundStyle(.ryco.foregroundMuted)
        Text(code.groups.joined(separator: " "))
          .rycoMono(.largeTitle)
          .minimumScaleFactor(0.6)
          .lineLimit(1)
          .foregroundStyle(.ryco.foreground)
          .accessibilityIdentifier("add-device.code")
        if let address = code.address {
          Text("\(texts.address) \(Text(address).foregroundStyle(.ryco.foreground).monospaced())")
            .rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .textSelection(.enabled)
    }
  }

  private func sharing(_ code: ConnectionReadDeviceCodeCommand.Result) -> some View {
    VStack(spacing: .ryco.x3) {
      if let countdown = state.countdown {
        Text(countdown)
          .rycoFont(.label)
          .monospacedDigit()
      }
      HStack(spacing: .ryco.x2) {
        switch device {
        case .phone:
          if let link = code.link {
            ShareLink(texts.shareLink, item: link).labelStyle(.titleOnly)
            Button(texts.copyLink) { copyText(link) }
          }
        case .computer:
          if let address = code.address {
            Button(texts.copyAddress) { copyText(address) }
          }
        }
        Button(texts.copyCode) { copyText(code.code) }
      }
      .buttonStyle(.rycoRowAction)
      Button(texts.newCode) { create(usedName) }
        .buttonStyle(.rycoRowAction)
        .disabled(isBusy)
      Text(
        device == .phone
          ? texts.scanInstructions
          : texts.desktopInstructions
      )
      .rycoFont(.label, leading: .relaxed)
    }
    .foregroundStyle(.ryco.foregroundMuted)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
  }

  private var naming: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(texts.optionalName)
        .rycoFont(.label, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
      RycoTextField(texts.nameExample, text: $name)
        .submitLabel(.done)
        .accessibilityLabel(texts.deviceName)
      Button(texts.namedCode) { create(name) }
        .buttonStyle(.rycoRowAction)
        .disabled(isBusy || name.trimmingCharacters(in: .whitespaces).isEmpty)
    }
  }

  /// What went wrong shows in the topic.
  private func create(_ name: String) {
    usedName = name
    core.send(
      ConnectionCreateDeviceCodeCommand(environmentId: environmentId, label: name),
      orSay: texts.createFailed, failureIsShown: true)
  }
}
