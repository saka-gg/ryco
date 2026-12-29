import Observation
import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// Dictation into one composer. The core has the phases and decides where the words go; this
/// records, and shows in the field what the core made of it.
@MainActor @Observable final class ComposerDictation {
  /// How many bars the meter has.
  static let levelCount = 28

  let store: TopicStore<VoiceDictationTopic>
  /// The loudness of the last moments, newest last.
  private(set) var levels = [Float](repeating: 0, count: levelCount)
  /// When listening began.
  private(set) var since: Date?

  @ObservationIgnored private let core: RycoCore
  @ObservationIgnored private let field: ComposerField
  @ObservationIgnored private let speech: any DictationService
  /// The recording that is under way, by the core's name for it.
  @ObservationIgnored private var run: String?
  @ObservationIgnored private var recorder: (any DictationRecording)?
  @ObservationIgnored private var recording: Task<Void, Never>?
  /// The last text dictation put into the field. Another one there is the reader's own.
  @ObservationIgnored private var written = ""
  @ObservationIgnored private var revision = 0
  /// Off once the reader took over: what the core still sends of it is old.
  @ObservationIgnored private var takesText = false
  @ObservationIgnored private var isFailed = false

  /// - Parameter speech: a test's; otherwise this phone's.
  init(
    core: RycoCore, field: ComposerField, environmentId: String, threadId: String,
    speech: (any DictationService)? = nil
  ) {
    self.core = core
    self.field = field
    self.speech = speech ?? LaunchOptions.current.dictation ?? SystemDictation()
    store = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
  }

  isolated deinit { recorder?.cancel() }

  var isActive: Bool {
    switch store.state?.phase {
    case .preparing, .listening, .finishing: true
    case .idle, .error, nil: false
    }
  }

  // MARK: What the reader does

  func start() {
    guard !isActive else { return }
    field.endComposing()
    written = field.text
    revision = store.state?.draft?.revision ?? 0
    takesText = true
    let selection = field.selection
    core.send(
      VoiceStartDictationCommand(
        environmentId: store.topic.environmentId, threadId: store.topic.threadId, text: written,
        start: selection.location, end: NSMaxRange(selection)))
  }

  func finish() { end(.finish) }
  func cancel() { end(.cancel) }
  func dismissError() { end(.dismiss) }

  /// What shows stays, and nothing more comes: the reader types, sends or leaves.
  func keep() {
    ScreenAwake.shared.set(false, for: .dictation)
    guard isActive || takesText else { return }
    takesText = false
    end(.keep)
  }

  private func end(_ how: VoiceDictationEnd) {
    core.send(
      VoiceEndDictationCommand(
        environmentId: store.topic.environmentId, threadId: store.topic.threadId, how: how))
    // The microphone does not wait for the core's answer, which an app that leaves the screen may
    // not live to see.
    guard how == .keep || how == .cancel else { return }
    recorder?.cancel()
    // It may still be asking for permission, and would open the microphone after that.
    recording?.cancel()
  }

  /// Typing beats talking: the words so far stay, and the field is the reader's again.
  func fieldDidChange() {
    if takesText, field.text != written { keep() }
  }

  // MARK: Following the core

  func follow() {
    guard let state = store.state else { return }
    if let draft = state.draft, draft.revision > revision {
      revision = draft.revision
      if takesText {
        written = draft.text
        field.show(draft.text, cursor: draft.cursor)
      }
    }
    if state.run != run {
      recording?.cancel()
      recorder?.cancel()
      recorder = nil
      run = state.run
      // Only an end counts: right after `start` the core has not heard of it yet.
      if run == nil { takesText = false }
      levels = Array(repeating: 0, count: Self.levelCount)
      recording = state.run.map { run in Task { await self.record(run) } }
    }
    // The bar says the rest: VoiceOver goes to it.
    if state.phase == .error, !isFailed {
      AccessibilityNotification.Announcement(state.message).post()
    }
    isFailed = state.phase == .error
    ScreenAwake.shared.set(state.phase == .listening, for: .dictation)
    switch state.phase {
    case .listening: since = since ?? .now
    case .finishing: recorder?.finish()
    case .preparing, .idle, .error: since = nil
    }
  }

  private func record(_ run: String) async {
    // The one the reader is writing in; asked now, because a question of iOS takes the focus.
    let keyboard = field.keyboardLanguage
    let preferred = Locale.preferredLanguages
    guard await speech.requestPermission() else {
      return await fail(run, .notAllowed)
    }
    guard !Task.isCancelled else { return }
    let onDevice = await speech.onDeviceLocales(
      for: [keyboard].compactMap(\.self) + preferred)
    // Without an answer the core is gone, and the recording with it.
    let choice = try? await core.run(
      VoiceChooseDictationLanguageCommand(
        run: run, keyboard: keyboard, preferred: preferred, onDevice: onDevice))
    guard let locale = choice?.locale, !Task.isCancelled, self.run == run else { return }
    if store.state?.phase == .finishing { return await report(run, .ended(.init())) }

    let recorder = speech.makeRecording()
    self.recorder = recorder
    recorder.onLevel = { [weak self] in self?.show(level: $0) }
    recorder.start(locale: locale)
    // One after the other: the words arrive in the order they were said.
    for await event in recorder.events {
      guard self.run == run else { break }
      await report(run, .init(event))
    }
  }

  private func fail(_ run: String, _ reason: VoiceDictationFailure) async {
    await report(run, .failed(.init(reason: reason)))
    await report(run, .ended(.init()))
  }

  private func report(_ run: String, _ event: VoiceDictationEvent) async {
    await core.attempt(VoiceReportDictationCommand(run: run, event: event))
  }

  private func show(level: Float) {
    levels.removeFirst()
    levels.append(level)
  }
}

extension VoiceDictationEvent {
  fileprivate init(_ event: DictationRecordingEvent) {
    self =
      switch event {
      case .listening: .listening(.init())
      case .heard(let text, let isFinal): .heard(.init(text: text, isFinal: isFinal))
      case .failed(let problem): .failed(.init(reason: .init(problem)))
      case .ended: .ended(.init())
      }
  }
}

extension VoiceDictationFailure {
  fileprivate init(_ problem: DictationProblem) {
    self =
      switch problem {
      case .aborted: .aborted
      case .noSpeech: .noSpeech
      case .notAllowed: .notAllowed
      case .noMicrophone: .audioCapture
      case .notOnDevice: .serviceNotAllowed
      case .unknown: .unknown
      }
  }
}

// MARK: What shows

/// Starts dictation, beside the send button.
struct ComposerDictateButton: View {
  let dictation: ComposerDictation

  var body: some View {
    Button(action: dictation.start) {
      RycoSymbol("mic", size: 17, weight: .medium)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 32, height: 32)
        // Toward the send button it ends where that one's area begins.
        .contentShape(.interaction, Rect(insets: .init(top: 6, leading: 10, bottom: 6, trailing: 2)))
    }
    .buttonStyle(.rycoPress)
    .disabled(dictation.store.state == nil)
    .accessibilityLabel(dictation.store.state?.labels.start ?? "")
    .accessibilityHint(dictation.store.state?.labels.startHint ?? "")
    .accessibilityIdentifier("composer.dictate")
  }

  private struct Rect: Shape {
    let insets: EdgeInsets
    func path(in rect: CGRect) -> Path {
      Path(
        CGRect(
          x: rect.minX - insets.leading, y: rect.minY - insets.top,
          width: rect.width + insets.leading + insets.trailing,
          height: rect.height + insets.top + insets.bottom))
    }
  }
}

/// In place of the composer's controls while somebody dictates: give up, how loud and how long,
/// done.
struct ComposerDictationBar: View {
  let dictation: ComposerDictation
  let state: VoiceDictationTopic.State

  @AccessibilityFocusState private var isOnFinish: Bool

  var body: some View {
    HStack(spacing: .ryco.x3) {
      round(
        "xmark", size: 13, label: state.labels.cancel, id: "composer.dictate.cancel",
        color: .ryco.icon, fill: .ryco.subtleStrong, action: dictation.cancel)
      Group {
        if state.phase == .listening {
          DictationMeter(dictation: dictation)
        } else {
          HStack(spacing: .ryco.x2) {
            ProgressView().tint(.ryco.spinner)
            Text(state.message).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(1)
          }
        }
      }
      .frame(maxWidth: .infinity)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(state.message)
      .accessibilityAddTraits(.updatesFrequently)
      if state.phase == .listening, let since = dictation.since {
        Text(timerInterval: since...Date.distantFuture, countsDown: false)
          .rycoFont(.label, .medium)
          .monospacedDigit()
          .foregroundStyle(.ryco.foregroundMuted)
          .fixedSize()
      }
      round(
        "checkmark", size: 14, label: state.labels.finish, id: "composer.dictate.finish",
        color: .ryco.primaryForeground, fill: .ryco.primary, action: dictation.finish
      )
      .accessibilityFocused($isOnFinish)
      .disabled(state.phase == .finishing)
      .opacity(state.phase == .finishing ? 0.3 : 1)
    }
    .padding(.horizontal, .ryco.x2)
    .padding(.bottom, .ryco.x2)
    // The meter needs its room.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("composer.dictation")
    // It took the place of the button that was tapped.
    .onAppear { isOnFinish = true }
  }

  private func round(
    _ symbol: String, size: CGFloat, label: String, id: String, color: Color, fill: Color,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoSymbol(symbol, size: size, weight: .semibold)
        .foregroundStyle(color)
        .frame(width: 32, height: 32)
        .background(fill, in: .circle)
        .contentShape(.interaction, Circle().inset(by: -6))
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
  }
}

private struct DictationMeter: View {
  let dictation: ComposerDictation

  var body: some View {
    let levels = dictation.levels
    Canvas { context, size in
      let step = size.width / CGFloat(levels.count)
      let width = min(3, step * 0.6)
      for (index, level) in levels.enumerated() {
        let height = max(width, CGFloat(level) * size.height)
        let bar = CGRect(
          x: CGFloat(index) * step + (step - width) / 2, y: (size.height - height) / 2,
          width: width, height: height)
        context.fill(
          Path(roundedRect: bar, cornerRadius: width / 2), with: .style(.ryco.stop))
      }
    }
    .frame(height: 24)
  }
}

/// Why dictation did not work, over the card, with the way to change it.
struct ComposerDictationNotice: View {
  let dictation: ComposerDictation

  @Environment(\.openURL) private var openURL

  var body: some View {
    if let state = dictation.store.state, state.phase == .error {
      VStack(alignment: .leading, spacing: 0) {
        Text(state.message)
          .rycoFont(.label, .medium)
          .foregroundStyle(.ryco.foreground)
          .fixedSize(horizontal: false, vertical: true)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x4) { buttons(state) }
          VStack(alignment: .leading, spacing: 0) { buttons(state) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x3)
      .padding(.top, .ryco.x3)
      .rycoSurface(.ryco.card, border: .ryco.border)
      .padding(.bottom, .ryco.x1_5)
      // Any larger and it covers the chat, with its own buttons and the composer off the screen.
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("composer.dictate.error")
    }
  }

  @ViewBuilder private func buttons(_ state: VoiceDictationTopic.State) -> some View {
    if let label = state.settingsLabel {
      button(label, id: "composer.dictate.settings") {
        dictation.dismissError()
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
      }
    }
    button(state.labels.dismiss, id: "composer.dictate.dismiss", dictation.dismissError)
  }

  private func button(
    _ title: String, id: String, _ action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title).rycoFont(.label, .medium).foregroundStyle(.ryco.mdLink)
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityIdentifier(id)
  }
}
