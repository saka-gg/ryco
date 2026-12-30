import RycoDesign
import RycoRuntime
import SwiftUI

/// The simulators and emulators of a chat's machine: what runs for this chat, what can be started,
/// and what the machine still needs before any of it works.
struct DevicesScreen: View {
  let environmentId: String
  let threadId: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    TopicReader(
      DevicesSheetTopic(environmentId: environmentId, threadId: threadId)
    ) { store, state in
      content(store.lists, state)
        .navigationTitle(state.title)
        .toolbar {
          ToolbarItem(placement: .topBarTrailing) {
            Button { act(.refresh) } label: { RycoSymbol("arrow.clockwise", size: 20) }
              .accessibilityLabel(state.refreshLabel)
              .accessibilityIdentifier("devices.refresh")
          }
        }
    }
    .navigationTitle("")
  }

  private func content(
    _ lists: DevicesSheetTopic.Lists, _ state: DevicesSheetTopic.State
  ) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x6) {
        if let starting = state.starting { progress(starting) }
        if let line = state.agentLine { note(line) }
        if let failure = state.failure {
          RycoErrorBanner(failure).accessibilityIdentifier("devices.failure")
        }
        if let limit = state.bootLimit { bootLimit(limit) }
        if let notice = state.notice {
          DevicesNoticeCard(notice: notice) { act($0 == .turnOn ? .turnOn : .finishSetup) }
        }
        attached(lists.attached.rows, state)
        if let apps = state.apps {
          DeviceAppsCard(environmentId: environmentId, threadId: threadId, tools: apps)
        }
        if let recording = state.recording { recordingCard(recording) }
        ForEach(state.sections, id: \.id) { section in
          RycoListSection(section.title, hasSymbols: true) {
            ForEach(lists.devices.rows.filter { $0.value.sectionId == section.id }) {
              row($0.value, isBusy: state.busy)
            }
          }
        }
        if let empty = state.empty {
          RycoEmptyState(
            empty.title, detail: empty.detail, variant: .plain, actionTitle: empty.actionLabel
          ) { act(.refresh) }
          .accessibilityIdentifier("devices.empty")
        }
        if let footnote = state.footnote { note(footnote) }
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.vertical, .ryco.x4)
    }
    .scrollDismissesKeyboard(.interactively)
    .refreshable {
      await core.attempt(
        DevicesActCommand(
          environmentId: environmentId, threadId: threadId, action: .refresh, udid: nil))
    }
    .accessibilityIdentifier("devices.list")
  }

  private func attached(
    _ rows: [KeyedRow<DevicesAttached>], _ state: DevicesSheetTopic.State
  ) -> some View {
    ForEach(rows) { row in
      let device = row.value
      VStack(alignment: .leading, spacing: .ryco.x2) {
        if row.id == rows.first?.id {
          Text(state.attachedTitle)
            .rycoFont(size: 13, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, .ryco.x2)
        }
        AttachedDeviceCard(
          device: device, labels: state, act: { act($0, device.id) }, open: { open(device.id) })
      }
    }
  }

  private func row(_ device: DevicesRow, isBusy: Bool) -> some View {
    Button {
      if device.action == .open { open(device.id) } else { act(.pick, device.id) }
    } label: {
      RycoListRow(device.name, detail: device.detail, symbol: device.symbol.rawValue) {
        if device.pending {
          ProgressView().tint(.ryco.spinner)
        } else if device.attached {
          RycoSymbol("checkmark", size: 15, weight: .semibold).foregroundStyle(.ryco.accentStrong)
        } else if device.enabled {
          RycoRowChevron()
        }
      }
    }
    .buttonStyle(.rycoPress(fill: .ryco.subtle, in: .rect))
    .disabled(!device.enabled || isBusy)
    .accessibilityAddTraits(device.attached ? .isSelected : [])
    .accessibilityIdentifier("devices.row.\(device.id)")
  }

  private func bootLimit(_ limit: DevicesBootLimit) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text(limit.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
      Text(limit.text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      ForEach(limit.candidates, id: \.udid) { candidate in
        Button(candidate.label) { act(.freeSlot, candidate.udid) }
          .buttonStyle(.rycoDecision(isPrimary: candidate.udid == limit.candidates.first?.udid))
      }
      Button(limit.cancelLabel) { act(.cancelBootLimit) }.buttonStyle(.rycoDecision())
    }
    .rycoPromptCard(.warning)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("devices.boot-limit")
  }

  private func recordingCard(_ recording: DevicesRecording) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(recording.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
          Text(recording.name).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          HStack(alignment: .firstTextBaseline, spacing: .ryco.x1_5) {
            if recording.recording {
              Circle().fill(.ryco.dangerForeground).frame(width: 8, height: 8)
                .accessibilityHidden(true)
            }
            Text(recording.text).rycoFont(.label).monospacedDigit()
              .foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Button(recording.actionLabel) { act(.toggleRecording) }
          .buttonStyle(.rycoRowAction)
          .disabled(!recording.enabled)
          .accessibilityIdentifier("devices.record")
      }
      if let error = recording.error { RycoErrorBanner(error) }
    }
    .rycoCard()
  }

  private func progress(_ text: String) -> some View {
    HStack(spacing: .ryco.x2_5) {
      ProgressView().tint(.ryco.spinner)
      Text(text).rycoFont(.footnote).foregroundStyle(.ryco.foreground)
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("devices.starting")
  }

  private func note(_ text: String) -> some View {
    Text(text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      .padding(.horizontal, .ryco.x2)
  }

  private func act(_ action: DevicesAction, _ udid: String? = nil) {
    core.send(
      DevicesActCommand(
        environmentId: environmentId, threadId: threadId, action: action, udid: udid))
  }

  private func open(_ udid: String) {
    act(.open, udid)
    router.openOverSheets(ThreadDeviceRoute(environmentId: environmentId, threadId: threadId))
  }
}

/// A device this chat has: its state, and the way to its live screen.
private struct AttachedDeviceCard: View {
  let device: DevicesAttached
  let labels: DevicesSheetTopic.State
  let act: (DevicesAction) -> Void
  let open: () -> Void

  @Environment(\.dynamicTypeSize) private var typeSize

  /// The largest text needs the card's width for the name alone.
  private var heading: AnyLayout {
    typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x2))
      : AnyLayout(HStackLayout(spacing: .ryco.x3))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Button { act(.choose) } label: {
        heading {
          RycoSymbol(device.symbol.rawValue, size: 22).foregroundStyle(.ryco.iconMuted)
            .frame(width: 28)
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(device.name).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
            Text(device.detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          if device.pending { ProgressView().tint(.ryco.spinner) }
          RycoStatusPill(device.statusLabel, tone: device.tone.pill)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress(in: .rect))
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(device.accessibilityLabel)
      .accessibilityAddTraits(device.chosen ? [.isButton, .isSelected] : .isButton)
      if let error = device.error { RycoErrorBanner(error) }
      if device.canOpen {
        Button(labels.openLabel, action: open)
          .buttonStyle(.rycoDecision(isPrimary: true))
          .accessibilityIdentifier("devices.open")
      }
      if device.canDetach || device.canShutDown {
        // Under each other where the words would break.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x2) { endings }
          VStack(alignment: .leading, spacing: .ryco.x2) { endings }
        }
        .buttonStyle(.rycoRowAction)
        .disabled(labels.busy)
      }
    }
    .padding(.ryco.x4)
    .rycoSurface(
      .ryco.card, border: device.chosen ? .ryco.accentStrong : .ryco.border, radius: .panel)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("devices.attached.\(device.id)")
  }

  @ViewBuilder private var endings: some View {
    if device.canDetach {
      Button(labels.detachLabel) { act(.detach) }
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityIdentifier("devices.detach")
    }
    if device.canShutDown {
      Button(labels.shutDownLabel) { act(.shutDown) }
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityIdentifier("devices.shut-down")
    }
  }
}

extension DevicesTone {
  fileprivate var pill: RycoStatusPill.Tone {
    switch self {
    case .running: .success
    case .busy: .accent
    case .stopped: .neutral
    case .error: .danger
    }
  }
}

/// Why there are no devices yet, and what is left to do on the machine.
private struct DevicesNoticeCard: View {
  let notice: DevicesNotice
  let act: (DevicesNoticeActionId) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(spacing: .ryco.x2_5) {
        if notice.loading { ProgressView().tint(.ryco.spinner) }
        Text(notice.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
      }
      if !notice.detail.isEmpty { quiet(notice.detail) }
      ForEach(Array(notice.steps.enumerated()), id: \.offset) { index, step in
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
          Text("\(index + 1).").rycoFont(.footnote, .bold).monospacedDigit()
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(step.label).rycoFont(.footnote, .medium)
            if let detail = step.detail { quiet(detail).textSelection(.enabled) }
          }
        }
        .foregroundStyle(.ryco.foreground)
        .accessibilityElement(children: .combine)
      }
      ForEach(notice.platforms, id: \.label) { platform in
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
          Circle().fill(platform.tone.color).frame(width: 8, height: 8)
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(platform.label).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
            quiet(platform.summary)
          }
        }
        .accessibilityElement(children: .combine)
      }
      if let action = notice.action {
        Button(action.label) { act(action.id) }
          .buttonStyle(.rycoDecision(isPrimary: true))
          .disabled(!action.enabled)
          .accessibilityIdentifier("devices.notice.action")
      }
      if let footnote = notice.footnote { quiet(footnote) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .rycoCard()
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("devices.notice")
  }

  private func quiet(_ text: String) -> some View {
    Text(text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
  }
}

extension DevicesPlatformTone {
  fileprivate var color: Color {
    switch self {
    case .ready: .ryco.success
    case .warn: .ryco.warning
    case .off: .ryco.iconMuted
    }
  }
}

/// Puts a built app on the chosen device and starts it.
private struct DeviceAppsCard: View {
  let environmentId: String
  let threadId: String
  let tools: DevicesAppTools

  @Environment(RycoCore.self) private var core
  @State private var path = ""
  @State private var bundleId = ""

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text(tools.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
      field(
        tools.pathLabel, prompt: tools.pathPlaceholder, text: $path, label: tools.installLabel,
        isWorking: tools.working == .install, identifier: "devices.install", run: install)
      field(
        tools.bundleLabel, prompt: tools.bundlePlaceholder, text: $bundleId,
        label: tools.launchLabel, isWorking: tools.working == .launch,
        identifier: "devices.launch", run: launch)
      ForEach(tools.recent, id: \.self) { recent in
        Button {
          bundleId = recent
          launch()
        } label: {
          Text(recent).rycoMono(.label).foregroundStyle(.ryco.accentStrong)
            .frame(minHeight: .ryco.touchTarget)
        }
        .buttonStyle(.rycoPress)
        .disabled(!canRun)
        .accessibilityLabel("\(tools.launchLabel) \(recent)")
      }
      if let message = tools.message {
        if tools.failed {
          RycoErrorBanner(message)
        } else {
          Text(message).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
      }
    }
    .rycoCard()
  }

  private var canRun: Bool { tools.enabled && tools.working == nil }

  private func field(
    _ title: String, prompt: String, text: Binding<String>, label: String, isWorking: Bool,
    identifier: String, run: @escaping () -> Void
  ) -> some View {
    let isEmpty = text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return VStack(alignment: .leading, spacing: .ryco.x1_5) {
      Text(title).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        .accessibilityHidden(true)
      HStack(spacing: .ryco.x2) {
        RycoTextField(prompt, text: text)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .keyboardType(.URL)
          .submitLabel(.go)
          .onSubmit { if !isEmpty, canRun { run() } }
          .accessibilityLabel(title)
          .accessibilityIdentifier("\(identifier).field")
        Button(action: run) {
          Text(label).opacity(isWorking ? 0 : 1)
            .overlay { if isWorking { ProgressView().tint(.ryco.spinner) } }
        }
        .buttonStyle(.rycoRowAction)
        .disabled(isEmpty || !canRun)
        .accessibilityIdentifier(identifier)
      }
    }
  }

  private func install() {
    Task {
      let installed = await core.attempt(
        DevicesInstallCommand(environmentId: environmentId, threadId: threadId, path: path))
      if let id = installed?.bundleId { bundleId = id }
    }
  }

  private func launch() {
    core.send(
      DevicesLaunchCommand(environmentId: environmentId, threadId: threadId, bundleId: bundleId))
  }
}
