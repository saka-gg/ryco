import RycoDesign
import RycoRuntime
import SwiftUI

/// The player over the composer while a reply of this chat is read aloud.
struct ReplyReaderBar: View {
  let environmentId: String
  let threadId: String

  @Environment(ReplyReader.self) private var reader
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let isHere =
      reader.reading?.environmentId == environmentId && reader.reading?.threadId == threadId
    ZStack {
      if isHere, let state = reader.store.state, let reply = state.reply {
        ReplyReaderControls(state: state, reply: reply)
          .padding(.horizontal, ComposerCard.sideInset)
          .padding(.bottom, .ryco.x1)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: isHere)
  }
}

private struct ReplyReaderControls: View {
  let state: VoiceReaderTopic.State
  let reply: VoiceReply

  @Environment(ReplyReader.self) private var reader
  @Environment(ThreadActions.self) private var actions
  @Environment(ThreadFeedModel.self) private var feed

  var body: some View {
    let labels = state.labels
    HStack(spacing: 0) {
      playButton
      Button(action: show) {
        VStack(alignment: .leading, spacing: 5) {
          Text(labels.title).rycoFont(.label, .medium).foregroundStyle(.ryco.foreground)
            .lineLimit(1)
          ProgressLine(progress: reply.progress)
        }
        .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(labels.title)
      .accessibilityValue(Text(reply.progress, format: .percent.precision(.fractionLength(0))))
      .accessibilityHint(labels.show)
      speed
      icon("xmark", size: 13, label: labels.stop, id: "reader.stop", action: reader.stop)
    }
    .padding(.horizontal, .ryco.x1)
    .rycoGlass(in: .capsule)
    // It has one line, which larger text would run out of.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("reader.bar")
  }

  @ViewBuilder private var playButton: some View {
    let labels = state.labels
    switch reply.phase {
    case .loading:
      ProgressView().tint(.ryco.spinner)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
    case .speaking:
      icon("pause.fill", size: 15, label: labels.pause, id: "reader.pause", action: reader.pause)
    case .paused:
      icon("play.fill", size: 15, label: labels.resume, id: "reader.resume", action: reader.resume)
    }
  }

  private var speed: some View {
    let chosen = state.rates.first(where: \.isSelected)?.label ?? ""
    return Menu {
      Picker(
        state.labels.speed,
        selection: Binding(
          get: { state.rates.first(where: \.isSelected)?.rate ?? 1 }, set: reader.setRate)
      ) {
        ForEach(state.rates, id: \.rate) { Text($0.label).tag($0.rate) }
      }
    } label: {
      Text(chosen)
        .rycoFont(.label, .medium)
        .monospacedDigit()
        .foregroundStyle(.ryco.foregroundMuted)
        .fixedSize()
        .padding(.horizontal, .ryco.x2)
        .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .accessibilityLabel(state.labels.speed)
    .accessibilityValue(chosen)
    .accessibilityIdentifier("reader.speed")
  }

  private func icon(
    _ name: String, size: CGFloat, label: String, id: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoSymbol(name, size: size, weight: .semibold)
        .foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.circle)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
  }

  private func show() {
    Task {
      guard let row = await actions.row(showing: reply.messageId) else { return }
      feed.show(row: row)
    }
  }
}

private struct ProgressLine: View {
  let progress: Double

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Capsule().fill(.ryco.subtleStrong)
      .overlay(alignment: .leading) {
        Capsule().fill(.ryco.primary)
          .scaleEffect(x: max(0.02, progress), anchor: .leading)
      }
      .clipShape(.capsule)
      .frame(height: 3)
      .animation(reduceMotion ? nil : .linear(duration: 0.3), value: progress)
      .accessibilityHidden(true)
  }
}

/// Starts or stops reading one reply, in its footer.
struct ReplyReadButton: View {
  let messageId: String

  @Environment(ReplyReader.self) private var reader
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    let isReading = reader.reading?.messageId == messageId
    Button {
      reader.toggle(
        environmentId: actions.environmentId, threadId: actions.threadId, messageId: messageId)
    } label: {
      RycoSymbol(isReading ? "stop.fill" : "speaker.wave.2", size: isReading ? 11 : 14)
        .foregroundStyle(isReading ? Color.ryco.primary : .ryco.foregroundTertiary)
        .frame(width: 28, height: 28)
        .contentShape(Circle().inset(by: -8))
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel((isReading ? reader.labels?.stop : reader.labels?.start) ?? "")
    .accessibilityIdentifier("thread.readAloud")
  }
}

/// Lets an arriving reply be felt. The core counts the ticks and follows the setting; the phone
/// stays still in Low Power Mode and while something covers the chat.
struct StreamHaptics: ViewModifier {
  let core: RycoCore
  let environmentId: String
  let threadId: String

  @Environment(Router.self) private var router
  @Environment(\.scenePhase) private var scenePhase
  @State private var ticks: TopicStore<VoiceStreamTicksTopic>?
  @State private var generator = UISelectionFeedbackGenerator()

  func body(content: Content) -> some View {
    content
      .onAppear {
        ticks = ticks ?? core.subscribe(
          to: VoiceStreamTicksTopic(environmentId: environmentId, threadId: threadId))
      }
      .onChange(of: ticks?.state?.count) { old, _ in
        let chat = router.chatInFront
        guard old != nil, scenePhase == .active, !ProcessInfo.processInfo.isLowPowerModeEnabled,
          chat?.environmentId == environmentId, chat?.threadId == threadId
        else { return }
        generator.selectionChanged()
      }
  }
}
