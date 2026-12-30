import RycoDesign
import RycoRuntime
import SwiftUI

/// The simulator or emulator a chat's agent uses, live. The owner drives it, everybody else
/// watches; the core knows who may.
struct DeviceViewerScreen: View {
  let environmentId: String
  let threadId: String

  var body: some View {
    RemoteScreenStage(environmentId: environmentId, threadId: threadId) { screen in
      TopicReader(
        DevicesViewerTopic(
          environmentId: environmentId, threadId: threadId, streamId: screen.streamId)
      ) { _, state in
        DeviceViewer(
          environmentId: environmentId, threadId: threadId, screen: screen, state: state)
      }
    }
  }
}

private struct DeviceViewer: View {
  let environmentId: String
  let threadId: String
  let screen: RemoteScreen
  let state: DevicesViewerTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  private var isTyping: Bool { screen.isTyping && state.canDrive }

  var body: some View {
    VStack(spacing: .ryco.x3) {
      if !state.choices.isEmpty {
        RycoChipBar(
          state.choices.map {
            RycoChoice($0.label, value: $0.udid, accessibilityLabel: $0.accessibilityLabel)
          },
          selection: Binding {
            state.choices.first(where: \.selected)?.udid ?? ""
          } set: {
            core.send(DevicesWatchCommand(streamId: screen.streamId, udid: $0))
          })
      }
      picture
      if state.statusFailed, let failure = state.status {
        RycoErrorBanner(failure)
          .padding(.horizontal, .ryco.listInset)
          .accessibilityIdentifier("device.failure")
      }
      if state.canDrive { controls }
    }
    .padding(.top, .ryco.x1)
    .ignoresSafeArea(.keyboard)
    .overlay(alignment: .bottom) {
      if isTyping {
        RemoteTypingBar(
          screen: screen, explanation: state.labels.typing, tabLabel: state.labels.tab,
          doneLabel: state.labels.done, type: type)
      }
    }
    .onChange(of: state.udid) { screen.isTyping = false }
    .toolbar {
      ToolbarItem(placement: .principal) { title }
      if screen.isZoomed {
        ToolbarItem(placement: .topBarTrailing) {
          Button { screen.fit() } label: {
            RycoSymbol("arrow.down.right.and.arrow.up.left", size: 20)
          }
          .accessibilityLabel(state.labels.fit)
          .accessibilityIdentifier("device.fit")
        }
      }
    }
    .onAppear {
      screen.onPictureEvent = { [core, streamId = screen.streamId] event in
        switch event {
        case .drew(let width, let height):
          core.send(
            DevicesDrawnCommand(
              streamId: streamId, event: .picture, width: Double(width), height: Double(height)))
        case .failed:
          core.send(DevicesDrawnCommand(streamId: streamId, event: .failed, width: 0, height: 0))
        }
      }
    }
  }

  private var title: some View {
    VStack(spacing: 0) {
      Text(state.name).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
      if !state.statusFailed, let status = state.status {
        Text(status).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          .accessibilityIdentifier("device.status")
      }
    }
    .lineLimit(1)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
    .accessibilityIdentifier("device.title")
  }

  private var picture: some View {
    RemoteCanvas(
      screen: screen, style: .follow, aspect: state.aspect.map { CGFloat($0) },
      rotation: state.rotation, subject: state.udid, canDrive: state.canDrive,
      label: state.screenLabel, keyboardLabel: state.labels.keyboard, identifier: "device.screen",
      onTouch: touch, onType: type
    )
    .padding(.horizontal, .ryco.x3)
    .overlay {
      if let cover = state.cover {
        RemoteCover(
          busy: cover.busy, title: cover.title, detail: cover.detail,
          actionLabel: cover.chooseLabel
        ) {
          router.openOverSheets(
            ThreadDevicesRoute(environmentId: environmentId, threadId: threadId))
        }
      }
    }
  }

  private var controls: some View {
    HStack(spacing: 0) {
      ForEach(state.buttons, id: \.id) { button in
        RemoteControl(label: button.label, symbol: button.id.symbol) {
          core.send(DevicesPressCommand(streamId: screen.streamId, button: button.id))
        }
        .accessibilityLabel(button.accessibilityLabel)
        .accessibilityIdentifier("device.\(button.id.rawValue)")
      }
      RemoteControl(label: state.labels.keyboard, symbol: "keyboard", isActive: isTyping) {
        screen.isTyping.toggle()
      }
      .accessibilityIdentifier("device.keyboard")
    }
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.horizontal, .ryco.x2)
    .rycoSurface(.ryco.card, border: .ryco.border, radius: .panel)
    .padding(.horizontal, .ryco.listInset)
    .padding(.bottom, .ryco.x2)
  }

  private func touch(_ touch: RemoteTouch) {
    let (phase, point): (DevicesTouchPhase, CGPoint)
    switch touch {
    case .down(let at): (phase, point) = (.down, at)
    case .move(let at): (phase, point) = (.move, at)
    case .up(let at): (phase, point) = (.up, at)
    case .cancel(let at): (phase, point) = (.cancel, at)
    case .tap, .scroll: return
    }
    core.send(
      DevicesTouchCommand(streamId: screen.streamId, phase: phase, x: point.x, y: point.y))
  }

  private func type(_ input: RemoteTyping) {
    let streamId = screen.streamId
    switch input {
    case .text(let text): core.send(DevicesTypeCommand(streamId: streamId, text: text))
    case .backspace: core.send(DevicesKeyCommand(streamId: streamId, key: .backspace))
    case .return: core.send(DevicesKeyCommand(streamId: streamId, key: .return))
    case .tab: core.send(DevicesKeyCommand(streamId: streamId, key: .tab))
    }
  }
}

extension DevicesButtonId {
  fileprivate var symbol: String {
    switch self {
    case .home: "house"
    case .back: "chevron.backward"
    case .recents: "square.on.square"
    case .rotate: "rotate.left"
    }
  }
}
