import NaturalLanguage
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
  @ObservationIgnored private var speaker: ReadAloudSpeaker?
  @ObservationIgnored private var spoken: VoiceUtterance?
  @ObservationIgnored private var language: String?
  @ObservationIgnored private var shownError: String?

  init(core: RycoCore) {
    self.core = core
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
  func leave(environmentId: String, threadId: String) {
    core.send(VoiceLeaveChatCommand(environmentId: environmentId, threadId: threadId))
  }

  // MARK: Following the core

  fileprivate func follow() {
    guard let state = store.state else { return }
    let next = state.reply.map {
      Reading(environmentId: $0.environmentId, threadId: $0.threadId, messageId: $0.messageId)
    }
    if next != reading {
      reading = next
      language = nil
    }
    say(state.utterance)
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
      if utterance.voice == nil { language = language ?? Self.language(of: utterance.text) }
      speaker.speak(
        id: utterance.id, text: utterance.text, rate: Float(utterance.rate),
        voiceIdentifier: utterance.voice, language: language)
      if utterance.isPaused { speaker.pause() }
    } else if utterance.isPaused != spoken?.isPaused {
      if utterance.isPaused { speaker.pause() } else { speaker.resume() }
    }
  }

  /// Nil for a text too short to tell; the next piece is asked then.
  private static func language(of text: String) -> String? {
    guard text.count >= 24 else { return nil }
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    guard let (language, confidence) = recognizer.languageHypotheses(withMaximum: 1).first,
      confidence > 0.6
    else { return nil }
    return language.rawValue
  }

  private func makeSpeaker() -> ReadAloudSpeaker {
    let speaker = ReadAloudSpeaker()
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
  func replyReader(_ reader: ReplyReader) -> some View {
    environment(reader)
      .onChange(of: reader.store.state, initial: true) { reader.follow() }
  }
}
