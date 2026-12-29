import AVFoundation
import Foundation

/// What says a reply, one piece after the other. The app has `ReadAloudSpeaker`; a test brings one
/// that keeps quiet.
@MainActor public protocol ReplySpeaking: AnyObject {
  /// A piece's end, by the id `speak` was given.
  var onUtterance: ((_ id: String, _ outcome: ReadAloudSpeaker.UtteranceOutcome) -> Void)? {
    get set
  }
  var onAudioEvent: ((ReadAloudSpeaker.AudioEvent) -> Void)? { get set }
  func speak(id: String, text: String, rate: Float, voiceIdentifier: String?, language: String?)
  func pause()
  func resume()
  func stop()
}

/// Speaks one reply segment at a time with the iOS system voices.
///
/// The audio session, only while a reply is read:
/// - `.playback`, so a reply the person asked for is heard with the ringer
///   switch on silent, like a podcast and unlike a notification sound;
/// - mode `.spokenAudio`, which tells iOS this is speech;
/// - `.duckOthers` lowers music playing in another app instead of stopping it,
///   and `.interruptSpokenAudioAndMixWithOthers` pauses another app's spoken
///   audio (a podcast, an audiobook) rather than talking over it. Both are the
///   options Apple gives for spoken prompts over other audio. A non-mixable
///   session would stop the person's music outright for every reply.
/// The session is handed back (with `.notifyOthersOnDeactivation`, so music
/// comes back up and a podcast may resume) shortly after reading pauses, stops
/// or finishes; the short delay keeps one reply's segments from unducking and
/// re-ducking music between them.
///
/// Call `stop()` before letting go of a speaker, so the session goes back.
@MainActor
public final class ReadAloudSpeaker: ReplySpeaking {
  public enum UtteranceOutcome: Equatable, Sendable {
    case finished
    /// Stopped by `stop` or replaced by the next `speak`.
    case cancelled
    case failed(message: String)
  }

  public enum AudioEvent: Equatable, Sendable {
    case interruptionBegan
    case interruptionEnded(shouldResume: Bool)
    /// The output the reply played on went away, such as unplugged headphones.
    case routeLost
  }

  public struct Voice: Identifiable, Equatable, Sendable {
    public enum Quality: String, Sendable {
      case standard = "default"
      case enhanced
      case premium
    }

    public let id: String
    public let name: String
    public let language: String
    public let languageName: String
    public let quality: Quality
  }

  /// An utterance's end, by the id `speak` was given.
  public var onUtterance: ((_ id: String, _ outcome: UtteranceOutcome) -> Void)?
  public var onAudioEvent: ((AudioEvent) -> Void)?

  private let makeEngine: @MainActor () -> any SpeechEngine
  private let session: any SpeechAudioSession
  private let deactivationDelay: Duration
  private var engine: any SpeechEngine
  /// The segment being read, so it can be read again from its start when iOS
  /// dropped it during an interruption.
  private var current: (id: String, utterance: AVSpeechUtterance)?
  /// Utterances this speaker stopped itself, so their cancel callback is not
  /// taken for iOS's.
  private var stoppedByUs = Set<ObjectIdentifier>()
  /// iOS cancelled the current segment while it was paused; `resume` reads it again.
  private var currentDropped = false
  private var paused = false
  private var sessionActive = false
  private var deactivation: Task<Void, Never>?

  init(
    session: any SpeechAudioSession, deactivationDelay: Duration = .milliseconds(400),
    makeEngine: @escaping @MainActor () -> any SpeechEngine
  ) {
    self.session = session
    self.deactivationDelay = deactivationDelay
    self.makeEngine = makeEngine
    engine = makeEngine()
    listen(to: engine)
    session.onSignal = { [weak self] in self?.handle($0) }
  }

  // MARK: Commands

  /// - Parameter language: the text's, when it is known; without a chosen voice one of that
  ///   language reads it.
  public func speak(
    id: String, text: String, rate: Float, voiceIdentifier: String? = nil, language: String? = nil
  ) {
    // Reported once the new state is in place: the handler may call back in here.
    let replaced = stopCurrent()
    defer { if let replaced { onUtterance?(replaced, .cancelled) } }
    let utterance = AVSpeechUtterance(string: text)
    utterance.rate = min(
      AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, rate))
    utterance.voice = Self.voice(identifier: voiceIdentifier, language: language)
    if let message = activateSession() {
      scheduleDeactivation()
      onUtterance?(id, .failed(message: message))
      return
    }
    current = (id, utterance)
    engine.speak(utterance)
  }

  public func pause() {
    guard hold() else { return }
    scheduleDeactivation()
  }

  public func resume() {
    guard let reading = current, paused else { return }
    if let message = activateSession() {
      current = nil
      paused = false
      scheduleDeactivation()
      onUtterance?(reading.id, .failed(message: message))
      return
    }
    paused = false
    if engine.isPaused, !currentDropped {
      engine.continueSpeaking()
    } else if currentDropped || !engine.isSpeaking {
      // iOS dropped the segment while it was paused: read it again from its start.
      currentDropped = false
      let again = AVSpeechUtterance(string: reading.utterance.speechString)
      again.rate = reading.utterance.rate
      again.voice = reading.utterance.voice
      current = (reading.id, again)
      engine.speak(again)
    }
  }

  public func stop() {
    let stopped = stopCurrent()
    scheduleDeactivation()
    if let stopped { onUtterance?(stopped, .cancelled) }
  }

  /// Stops the segment being read, if any, and returns its id for the caller to report.
  private func stopCurrent() -> String? {
    paused = false
    currentDropped = false
    guard let reading = current else { return nil }
    current = nil
    if engine.isSpeaking || engine.isPaused {
      stoppedByUs.insert(ObjectIdentifier(reading.utterance))
      engine.stopSpeaking()
    }
    return reading.id
  }

  /// Pauses the segment being read; false when nothing was.
  private func hold() -> Bool {
    guard current != nil, !paused else { return false }
    paused = true
    if engine.isSpeaking { engine.pauseSpeaking() }
    return true
  }

  // MARK: Voices

  /// The installed voices, without the novelty ones (Bells, Bubbles…), which
  /// cannot read a reply. Off the main thread: the first call can take a moment.
  public nonisolated static func voices() async -> [Voice] {
    AVSpeechSynthesisVoice.speechVoices().compactMap { voice in
      if voice.voiceTraits.contains(.isNoveltyVoice) { return nil }
      let quality: Voice.Quality =
        switch voice.quality {
        case .premium: .premium
        case .enhanced: .enhanced
        default: .standard
        }
      return Voice(
        id: voice.identifier,
        name: voice.name,
        language: voice.language,
        languageName: Locale.current.localizedString(forIdentifier: voice.language)
          ?? voice.language,
        quality: quality
      )
    }
  }

  /// The chosen voice, or a voice of the text's language, or the system's default when none was
  /// chosen or the chosen one is not on this device (deleted, or a setting from another phone).
  private static func voice(
    identifier: String?, language: String?
  ) -> AVSpeechSynthesisVoice? {
    if let identifier, !identifier.isEmpty,
      let chosen = AVSpeechSynthesisVoice(identifier: identifier)
    {
      return chosen
    }
    let current = AVSpeechSynthesisVoice.currentLanguageCode()
    // The person's own region of a language comes first: en-GB, not just any English.
    if let language = language.map(SpokenLanguage.voiceLanguage),
      current != language, !current.hasPrefix(language + "-"),
      let voice = AVSpeechSynthesisVoice(language: language)
    {
      return voice
    }
    return AVSpeechSynthesisVoice(language: current)
  }

  // MARK: Audio session

  /// The error's description when iOS refuses the session (a call).
  private func activateSession() -> String? {
    deactivation?.cancel()
    do {
      try session.activate()
      sessionActive = true
      return nil
    } catch {
      return error.localizedDescription
    }
  }

  /// Hands the session back soon unless reading goes on before then.
  private func scheduleDeactivation() {
    deactivation?.cancel()
    deactivation = Task { [weak self, deactivationDelay] in
      try? await Task.sleep(for: deactivationDelay)
      guard !Task.isCancelled else { return }
      self?.deactivateSession()
    }
  }

  private func deactivateSession() {
    guard sessionActive, current == nil || paused else { return }
    sessionActive = false
    session.deactivate()
  }

  private func handle(_ signal: SpeechAudioSignal) {
    switch signal {
    case .interruptionBegan:
      // iOS has taken the session; hold the segment where it is until the player decides.
      sessionActive = false
      _ = hold()
      onAudioEvent?(.interruptionBegan)
    case .interruptionEnded(let shouldResume):
      onAudioEvent?(.interruptionEnded(shouldResume: shouldResume))
    case .routeLost:
      // Headphones came out: stop at once rather than carry on from the loudspeaker.
      pause()
      onAudioEvent?(.routeLost)
    case .mediaServicesReset:
      // Every audio object is gone, so the segment fails and a new synthesizer
      // reads the next one.
      let reading = current
      current = nil
      paused = false
      currentDropped = false
      sessionActive = false
      stoppedByUs.removeAll()
      engine.onEnd = nil
      engine = makeEngine()
      listen(to: engine)
      if let reading { onUtterance?(reading.id, .failed(message: "Audio services restarted.")) }
    }
  }

  // MARK: Synthesizer

  private func listen(to engine: any SpeechEngine) {
    engine.onEnd = { [weak self] in self?.utteranceEnded($0, $1) }
  }

  private func utteranceEnded(_ utterance: ObjectIdentifier, _ end: SpeechEnd) {
    if stoppedByUs.remove(utterance) != nil { return }
    guard let reading = current, ObjectIdentifier(reading.utterance) == utterance else { return }
    if end == .cancelled, paused {
      // Dropped by iOS during an interruption: read it again when resumed.
      currentDropped = true
      return
    }
    current = nil
    paused = false
    // The player speaks the next segment at once; the session goes only if it does not.
    scheduleDeactivation()
    onUtterance?(
      reading.id, end == .finished ? .finished : .failed(message: "The system stopped speech."))
  }
}

enum SpeechEnd: Sendable {
  case finished
  case cancelled
}

/// The part of `AVSpeechSynthesizer` the speaker uses.
@MainActor
protocol SpeechEngine: AnyObject {
  var onEnd: ((ObjectIdentifier, SpeechEnd) -> Void)? { get set }
  var isSpeaking: Bool { get }
  var isPaused: Bool { get }
  func speak(_ utterance: AVSpeechUtterance)
  func pauseSpeaking()
  func continueSpeaking()
  func stopSpeaking()
}

enum SpeechAudioSignal: Equatable, Sendable {
  case interruptionBegan
  case interruptionEnded(shouldResume: Bool)
  case routeLost
  case mediaServicesReset
}

@MainActor
protocol SpeechAudioSession: AnyObject {
  var onSignal: ((SpeechAudioSignal) -> Void)? { get set }
  func activate() throws
  func deactivate()
}
