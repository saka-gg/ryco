#if os(iOS)
  import AVFoundation

  extension ReadAloudSpeaker {
    public convenience init() {
      self.init(session: SystemSpeechSession(), makeEngine: SystemSpeechEngine.init)
    }
  }

  @MainActor
  private final class SystemSpeechEngine: NSObject, SpeechEngine, AVSpeechSynthesizerDelegate {
    var onEnd: ((ObjectIdentifier, SpeechEnd) -> Void)?
    private let synthesizer = AVSpeechSynthesizer()

    override init() {
      super.init()
      synthesizer.delegate = self
    }

    var isSpeaking: Bool { synthesizer.isSpeaking }
    var isPaused: Bool { synthesizer.isPaused }
    func speak(_ utterance: AVSpeechUtterance) { synthesizer.speak(utterance) }
    func pauseSpeaking() { synthesizer.pauseSpeaking(at: .immediate) }
    func continueSpeaking() { synthesizer.continueSpeaking() }
    func stopSpeaking() { synthesizer.stopSpeaking(at: .immediate) }

    nonisolated func speechSynthesizer(
      _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
    ) {
      ended(ObjectIdentifier(utterance), .finished)
    }

    nonisolated func speechSynthesizer(
      _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
    ) {
      ended(ObjectIdentifier(utterance), .cancelled)
    }

    /// AVFoundation does not promise a thread.
    private nonisolated func ended(_ utterance: ObjectIdentifier, _ end: SpeechEnd) {
      if Thread.isMainThread {
        MainActor.assumeIsolated { onEnd?(utterance, end) }
      } else {
        DispatchQueue.main.async { self.onEnd?(utterance, end) }
      }
    }
  }

  @MainActor
  private final class SystemSpeechSession: SpeechAudioSession {
    var onSignal: ((SpeechAudioSignal) -> Void)?
    private let session = AVAudioSession.sharedInstance()
    private let observers = NotificationObservers()

    init() {
      observers.onMain(AVAudioSession.interruptionNotification, object: session) {
        [weak self] in self?.interrupted($0)
      }
      observers.onMain(AVAudioSession.routeChangeNotification, object: session) {
        [weak self] in self?.routeChanged($0)
      }
      observers.onMain(AVAudioSession.mediaServicesWereResetNotification, object: session) {
        [weak self] _ in self?.onSignal?(.mediaServicesReset)
      }
    }

    func activate() throws {
      try session.setCategory(
        .playback, mode: .spokenAudio,
        options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
      try session.setActive(true)
    }

    func deactivate() {
      // Dictation may have set its own record session since; that one is not ours to end.
      guard session.category == .playback else { return }
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func interrupted(_ notification: Notification) {
      guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else {
        return
      }
      switch AVAudioSession.InterruptionType(rawValue: raw) {
      case .began:
        onSignal?(.interruptionBegan)
      case .ended:
        let options = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
        onSignal?(
          .interruptionEnded(
            shouldResume: AVAudioSession.InterruptionOptions(rawValue: options)
              .contains(.shouldResume)))
      default:
        return
      }
    }

    private func routeChanged(_ notification: Notification) {
      guard let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
        AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable
      else { return }
      onSignal?(.routeLost)
    }
  }
#endif
