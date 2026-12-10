import AVFoundation
import Foundation

/// Speaks one reply segment at a time with the iOS system voices, for the
/// shared read-aloud player in JavaScript. AVFoundation only, so it typechecks
/// on its own; `RycoReadAloudModule` is the Expo bridge around it.
///
/// Everything here runs on the main queue: the module hops there for every
/// call, notifications are observed there, and synthesizer callbacks hop there.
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
final class ReadAloudSpeaker: NSObject, AVSpeechSynthesizerDelegate {
  enum UtteranceOutcome: String {
    case finished
    /// Stopped by `stop` or replaced by the next `speak`.
    case cancelled
    case failed
  }

  enum AudioEvent {
    case interruptionBegan
    case interruptionEnded(shouldResume: Bool)
    /// The output the reply played on went away, such as unplugged headphones.
    case routeLost
  }

  struct Voice {
    let identifier: String
    let name: String
    let language: String
    let languageName: String
    let quality: String
  }

  /// An utterance's end, by the id JavaScript gave it.
  var onUtterance: ((_ id: String, _ outcome: UtteranceOutcome, _ message: String?) -> Void)?
  var onAudioEvent: ((AudioEvent) -> Void)?

  private static let deactivationDelay: TimeInterval = 0.4

  private var synthesizer = AVSpeechSynthesizer()
  /// The segment being read: JavaScript's id and what it asked for, so it can be read again
  /// from its start when iOS dropped it during an interruption.
  private var current: (id: String, utterance: AVSpeechUtterance)?
  /// Utterances this speaker stopped itself, so their cancel callback is not taken for iOS's.
  private var stoppedByUs = Set<ObjectIdentifier>()
  /// iOS cancelled the current segment while it was paused; `resume` reads it again.
  private var currentDropped = false
  private var paused = false
  private var sessionActive = false
  private var deactivationGeneration = 0
  private var observers: [NSObjectProtocol] = []

  override init() {
    super.init()
    synthesizer.delegate = self
    observeAudioSession()
  }

  deinit {
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  // MARK: Commands

  func speak(id: String, text: String, rate: Float, voiceIdentifier: String?) {
    stopCurrent()
    let utterance = AVSpeechUtterance(string: text)
    utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, rate))
    utterance.voice = Self.voice(identifier: voiceIdentifier)
    if let message = activateSession() {
      onUtterance?(id, .failed, message)
      scheduleDeactivation()
      return
    }
    paused = false
    currentDropped = false
    current = (id, utterance)
    synthesizer.speak(utterance)
  }

  func pause() {
    guard current != nil, !paused else { return }
    paused = true
    if synthesizer.isSpeaking { synthesizer.pauseSpeaking(at: .immediate) }
    scheduleDeactivation()
  }

  func resume() {
    guard let reading = current, paused else { return }
    if let message = activateSession() {
      current = nil
      paused = false
      onUtterance?(reading.id, .failed, message)
      scheduleDeactivation()
      return
    }
    paused = false
    if synthesizer.isPaused && !currentDropped {
      synthesizer.continueSpeaking()
    } else if currentDropped || !synthesizer.isSpeaking {
      // iOS dropped the segment while it was paused: read it again from its start.
      currentDropped = false
      let again = Self.copy(of: reading.utterance)
      current = (reading.id, again)
      synthesizer.speak(again)
    }
  }

  func stop() {
    stopCurrent()
    scheduleDeactivation()
  }

  /// Stops the segment being read, if any, reporting it as cancelled.
  private func stopCurrent() {
    paused = false
    currentDropped = false
    guard let reading = current else { return }
    current = nil
    stoppedByUs.insert(ObjectIdentifier(reading.utterance))
    if synthesizer.isSpeaking || synthesizer.isPaused {
      synthesizer.stopSpeaking(at: .immediate)
    } else {
      stoppedByUs.remove(ObjectIdentifier(reading.utterance))
    }
    onUtterance?(reading.id, .cancelled, nil)
  }

  // MARK: Voices

  /// The installed voices, without the novelty ones (Bells, Bubbles…), which cannot read a reply.
  static func voices() -> [Voice] {
    AVSpeechSynthesisVoice.speechVoices().compactMap { voice in
      if #available(iOS 17.0, *), voice.voiceTraits.contains(.isNoveltyVoice) { return nil }
      return Voice(
        identifier: voice.identifier,
        name: voice.name,
        language: voice.language,
        languageName: Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language,
        quality: qualityName(voice.quality)
      )
    }
  }

  private static func qualityName(_ quality: AVSpeechSynthesisVoiceQuality) -> String {
    switch quality {
    case .premium: return "premium"
    case .enhanced: return "enhanced"
    default: return "default"
    }
  }

  /// The chosen voice, or the system's default voice for the person's language when none was
  /// chosen or the chosen one is not on this device (deleted, or a setting from another phone).
  private static func voice(identifier: String?) -> AVSpeechSynthesisVoice? {
    if let identifier, !identifier.isEmpty, let chosen = AVSpeechSynthesisVoice(identifier: identifier) {
      return chosen
    }
    return AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())
  }

  private static func copy(of utterance: AVSpeechUtterance) -> AVSpeechUtterance {
    let copy = AVSpeechUtterance(string: utterance.speechString)
    copy.rate = utterance.rate
    copy.voice = utterance.voice
    return copy
  }

  // MARK: Audio session

  /// Activates the spoken-audio session; the error's description when iOS refuses (a call).
  private func activateSession() -> String? {
    deactivationGeneration += 1
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(
        .playback,
        mode: .spokenAudio,
        options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers]
      )
      try session.setActive(true)
      sessionActive = true
      return nil
    } catch {
      return error.localizedDescription
    }
  }

  /// Hands the session back soon unless reading goes on before then.
  private func scheduleDeactivation() {
    deactivationGeneration += 1
    let generation = deactivationGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.deactivationDelay) { [weak self] in
      guard let self, self.deactivationGeneration == generation else { return }
      self.deactivateSession()
    }
  }

  private func deactivateSession() {
    guard sessionActive, current == nil || paused else { return }
    sessionActive = false
    let session = AVAudioSession.sharedInstance()
    // Dictation may have set its own record session since; that one is not ours to end.
    guard session.category == .playback else { return }
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func observeAudioSession() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: session, queue: .main
      ) { [weak self] notification in
        self?.handleInterruption(notification)
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
      ) { [weak self] notification in
        self?.handleRouteChange(notification)
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main
      ) { [weak self] _ in
        self?.handleMediaServicesReset()
      })
  }

  private func handleInterruption(_ notification: Notification) {
    guard
      let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    switch type {
    case .began:
      // iOS has taken the session; hold the segment where it is until JavaScript decides.
      sessionActive = false
      if current != nil, !paused {
        paused = true
        if synthesizer.isSpeaking { synthesizer.pauseSpeaking(at: .immediate) }
      }
      onAudioEvent?(.interruptionBegan)
    case .ended:
      let rawOptions = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
      onAudioEvent?(.interruptionEnded(shouldResume: options.contains(.shouldResume)))
    @unknown default:
      return
    }
  }

  private func handleRouteChange(_ notification: Notification) {
    guard
      let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
      AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable
    else { return }
    // Headphones came out: stop at once rather than carry on from the loudspeaker.
    if current != nil, !paused {
      paused = true
      if synthesizer.isSpeaking { synthesizer.pauseSpeaking(at: .immediate) }
      scheduleDeactivation()
    }
    onAudioEvent?(.routeLost)
  }

  /// The media server restarted: every audio object is gone, so the reply fails and a new
  /// synthesizer reads the next one.
  private func handleMediaServicesReset() {
    let reading = current
    current = nil
    paused = false
    currentDropped = false
    sessionActive = false
    stoppedByUs.removeAll()
    synthesizer.delegate = nil
    synthesizer = AVSpeechSynthesizer()
    synthesizer.delegate = self
    if let reading { onUtterance?(reading.id, .failed, "Audio services restarted.") }
  }

  // MARK: AVSpeechSynthesizerDelegate

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    let key = ObjectIdentifier(utterance)
    onMain { [weak self] in
      guard let self else { return }
      self.stoppedByUs.remove(key)
      guard let reading = self.current, ObjectIdentifier(reading.utterance) == key else { return }
      self.current = nil
      self.paused = false
      // JavaScript speaks the next segment at once; the session goes only if it does not.
      self.scheduleDeactivation()
      self.onUtterance?(reading.id, .finished, nil)
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    let key = ObjectIdentifier(utterance)
    onMain { [weak self] in
      guard let self else { return }
      if self.stoppedByUs.remove(key) != nil { return }
      guard let reading = self.current, ObjectIdentifier(reading.utterance) == key else { return }
      if self.paused {
        // Dropped by iOS during an interruption: read it again when resumed.
        self.currentDropped = true
        return
      }
      self.current = nil
      self.scheduleDeactivation()
      self.onUtterance?(reading.id, .failed, "The system stopped speech.")
    }
  }

  private func onMain(_ body: @escaping () -> Void) {
    if Thread.isMainThread {
      body()
    } else {
      DispatchQueue.main.async(execute: body)
    }
  }
}
