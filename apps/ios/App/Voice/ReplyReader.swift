import RycoPlatform
import RycoRuntime
import SwiftUI

/// The app's one voice. The core decides what it says and when; this says it, and reports how it
/// went.
@MainActor @Observable final class ReplyReader {
  /// The reply being read. Rows read this and not the topic, which changes with every sentence.
  struct Reading: Equatable {
    var environmentId: String
    var threadId: String
    var messageId: String
  }

  private(set) var reading: Reading?
  let store: TopicStore<VoiceReaderTopic>

  @ObservationIgnored private let core: RycoCore
  /// Made for the first reply: a synthesizer takes a moment.
  @ObservationIgnored private var speaker: (any ReplySpeaking)?
  @ObservationIgnored private var spoken: VoiceUtterance?
  @ObservationIgnored private var language: SpokenLanguage?
  @ObservationIgnored private let makeVoice: @MainActor () -> any ReplySpeaking
  @ObservationIgnored private var shownError: String?

  /// - Parameter makeVoice: a test's; otherwise the phone's.
  init(core: RycoCore, makeVoice: (@MainActor () -> any ReplySpeaking)? = nil) {
    self.core = core
    self.makeVoice =
      makeVoice ?? {
        #if DEBUG
          if LaunchOptions.current.readsSilently { return SilentVoice() }
        #endif
        return ReadAloudSpeaker()
      }
    store = core.subscribe(to: VoiceReaderTopic())
  }

  var labels: VoiceReaderLabels? { store.state?.labels }

  // MARK: What the reader does

  /// Reads a reply, or stops when it is this one. Without an id it is the chat's last reply.
  func toggle(environmentId: String, threadId: String, messageId: String? = nil) {
    core.send(
      VoiceToggleReadingCommand(
        environmentId: environmentId, threadId: threadId, messageId: messageId),
      orSay: labels?.failed ?? "")
  }

  func pause() { core.send(VoicePauseReadingCommand()) }
  func resume() { core.send(VoiceResumeReadingCommand()) }
  func stop() { core.send(VoiceStopReadingCommand()) }
  func setRate(_ rate: Double) { core.send(VoiceSetReadingRateCommand(rate: rate)) }

  /// The chat is closed, not just covered.
  fileprivate func leave(_ chat: Reading) {
    core.send(VoiceLeaveChatCommand(environmentId: chat.environmentId, threadId: chat.threadId))
  }

  // MARK: Following the core

  func follow() {
    guard let state = store.state else { return }
    let next = state.reply.map {
      Reading(environmentId: $0.environmentId, threadId: $0.threadId, messageId: $0.messageId)
    }
    if next != reading {
      reading = next
      language = nil
    }
    if language == nil, let reply = state.reply, state.utterance != nil {
      language = SpokenLanguage(sample: reply.sample)
    }
    say(state.utterance)
    ScreenAwake.shared.set(state.utterance?.isPaused == false, for: .reading)
    if state.error != shownError {
      shownError = state.error
      if let error = state.error { CoreNotices.shared.say(state.labels.failed, detail: error) }
    }
  }

  private func say(_ utterance: VoiceUtterance?) {
    defer { spoken = utterance }
    guard let utterance else {
      if spoken != nil { speaker?.stop() }
      return
    }
    let speaker = speaker ?? makeSpeaker()
    if utterance.id != spoken?.id {
      speaker.speak(
        id: utterance.id, text: utterance.text, rate: Float(utterance.rate),
        voiceIdentifier: utterance.voice,
        language: utterance.voice == nil ? language?.language(of: utterance.text) : nil)
      if utterance.isPaused { speaker.pause() }
    } else if utterance.isPaused != spoken?.isPaused {
      if utterance.isPaused { speaker.pause() } else { speaker.resume() }
    }
  }

  private func makeSpeaker() -> any ReplySpeaking {
    let speaker = makeVoice()
    speaker.onUtterance = { [core] id, outcome in
      switch outcome {
      case .finished: core.send(VoiceReportUtteranceCommand(id: id, finished: true))
      case .failed: core.send(VoiceReportUtteranceCommand(id: id, finished: false))
      // The core asked for it.
      case .cancelled: break
      }
    }
    speaker.onAudioEvent = { [core] event in
      let event: VoiceAudioEvent =
        switch event {
        case .interruptionBegan: .interruptionBegan
        case .interruptionEnded(let shouldResume):
          shouldResume ? .interruptionEndedResume : .interruptionEnded
        case .routeLost: .routeLost
        }
      core.send(VoiceReportAudioCommand(event: event))
    }
    self.speaker = speaker
    return speaker
  }
}

extension View {
  /// Lets the app speak, for the root of the window.
  func replyReader(_ reader: ReplyReader, router: Router) -> some View {
    environment(reader)
      .onChange(of: reader.store.state, initial: true) { reader.follow() }
      // Here and not where its screen disappears: one that other screens covered is not told when
      // it is closed under them.
      .onChange(of: reader.reading.map { router.holds($0) } ?? true) { _, isHeld in
        if !isHeld, let chat = reader.reading { reader.leave(chat) }
      }
  }
}

extension Router {
  fileprivate func holds(_ chat: ReplyReader.Reading) -> Bool {
    holdsChat(environmentId: chat.environmentId, threadId: chat.threadId)
  }
}
