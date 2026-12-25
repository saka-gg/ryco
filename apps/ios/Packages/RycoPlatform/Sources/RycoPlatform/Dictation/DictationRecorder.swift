#if os(iOS)
  import AVFoundation
  import Speech

  /// Turns speech into text on this phone, once: from `start` to `ended`.
  ///
  /// Every request requires recognition on the device, so iOS refuses instead of sending the
  /// sound to a server, and nothing is recorded to a file.
  ///
  /// iOS closes a piece of speech at each pause and starts the next text from nothing. `heard`
  /// says which text was a piece's last, and a later piece brings the space before it along.
  @MainActor
  public final class DictationRecorder {
    public enum Problem: Sendable {
      case aborted, noSpeech, notAllowed, noMicrophone, notOnDevice, unknown
    }

    public enum Event: Sendable {
      /// The microphone is open.
      case listening
      case heard(String, isFinal: Bool)
      /// `ended` still follows.
      case failed(Problem)
      case ended
    }

    public let events: AsyncStream<Event>
    /// How loud it is, from 0 to 1, about twelve times a second.
    public var onLevel: ((Float) -> Void)?

    /// How long the last words may take after the microphone closed.
    private static let lastWords = Duration.seconds(2)

    private let send: AsyncStream<Event>.Continuation
    private let audio = AVAudioEngine()
    private let session = AVAudioSession.sharedInstance()
    private let feed = Feed()
    private let observers = NotificationObservers()
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    /// Results of an older task are nobody's.
    private var generation = 0
    private var hasFinalPiece = false
    private var hasTap = false
    private var isFinishing = false
    private var isOver = false
    private var isListening = false

    public init() {
      (events, send) = AsyncStream.makeStream()
    }

    // MARK: Before it starts

    /// Asks for the microphone and speech recognition; iOS shows each question once.
    public nonisolated static func requestPermission() async -> Bool {
      let speech = await withCheckedContinuation { continuation in
        SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
      }
      guard speech == .authorized else { return false }
      return await AVAudioApplication.requestRecordPermission()
    }

    /// The locales of these languages (and English) that this phone recognizes by itself.
    /// Asking about one takes iOS a moment, so only those that can be chosen are asked about.
    @concurrent public nonisolated static func onDeviceLocales(
      for languages: [String]
    ) async -> [String] {
      let wanted = Set((languages + ["en"]).compactMap { Locale(identifier: $0).language.languageCode })
      return SFSpeechRecognizer.supportedLocales()
        .filter { $0.language.languageCode.map(wanted.contains) ?? false }
        .filter { SFSpeechRecognizer(locale: $0)?.supportsOnDeviceRecognition == true }
        .map { $0.identifier(.bcp47) }
        .sorted()
    }

    // MARK: Recording

    public func start(locale: String) {
      guard !isOver, !isListening else { return }
      guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
        recognizer.supportsOnDeviceRecognition
      else { return fail(.notOnDevice) }
      self.recognizer = recognizer
      do {
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        // Else the phone does not tap when recording begins and ends.
        try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        observe()
        recognize()
        try openMicrophone()
      } catch {
        return fail(.noMicrophone)
      }
      isListening = true
      send.yield(.listening)
    }

    /// Closes the microphone and waits for the last words.
    public func finish() {
      guard !isOver, !isFinishing else { return }
      guard isListening else { return end() }
      isFinishing = true
      closeMicrophone()
      feed.end()
      Task { [weak self] in
        try? await Task.sleep(for: Self.lastWords)
        self?.end()
      }
    }

    /// Stops at once, without the last words.
    public func cancel() { end() }

    private func fail(_ problem: Problem) {
      guard !isOver else { return }
      send.yield(.failed(problem))
      end()
    }

    private func end() {
      guard !isOver else { return }
      isOver = true
      generation += 1
      closeMicrophone()
      feed.end()
      task?.cancel()
      task = nil
      // Music another app played comes back. Not when someone else took the session meanwhile.
      if session.category == .record {
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
      }
      send.yield(.ended)
      send.finish()
    }

    // MARK: The microphone

    private func openMicrophone() throws {
      let input = audio.inputNode
      let format = input.outputFormat(forBus: 0)
      // What a phone without a free microphone answers; a tap with it would crash.
      guard format.sampleRate > 0, format.channelCount > 0 else {
        throw CocoaError(.featureUnsupported)
      }
      Self.tap(input, format, feed) { [weak self] level in
        DispatchQueue.main.async { self?.onLevel?(level) }
      }
      hasTap = true
      audio.prepare()
      try audio.start()
    }

    private func closeMicrophone() {
      if audio.isRunning { audio.stop() }
      if hasTap { audio.inputNode.removeTap(onBus: 0) }
      hasTap = false
    }

    /// Outside the main actor: the block runs on the audio's own thread.
    private nonisolated static func tap(
      _ input: AVAudioInputNode, _ format: AVAudioFormat, _ feed: Feed,
      _ onLevel: @escaping @Sendable (Float) -> Void
    ) {
      let size = AVAudioFrameCount(format.sampleRate / 12)
      input.installTap(onBus: 0, bufferSize: size, format: format) { @Sendable buffer, _ in
        feed.append(buffer)
        onLevel(level(of: buffer))
      }
    }

    /// Quiet rooms are around -50 dB, a voice close to the phone around -15.
    private nonisolated static func level(of buffer: AVAudioPCMBuffer) -> Float {
      guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
      var sum: Float = 0
      for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
      let decibels = 10 * log10(max(sum / Float(buffer.frameLength), 1e-10))
      return min(1, max(0, (decibels + 50) / 38))
    }

    private func observe() {
      observers.onMain(AVAudioSession.interruptionNotification, object: session) {
        [weak self] notification in
        let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        // A call or Siri: what was said until now is kept.
        if raw == AVAudioSession.InterruptionType.began.rawValue { self?.finish() }
      }
      observers.onMain(AVAudioSession.mediaServicesWereResetNotification, object: session) {
        [weak self] _ in self?.finish()
      }
      observers.onMain(.AVAudioEngineConfigurationChange, object: audio) { [weak self] _ in
        self?.microphoneChanged()
      }
    }

    /// Headphones came or went, which stops the engine: go on with the microphone there is now.
    private func microphoneChanged() {
      guard isListening, !isFinishing, !isOver, !audio.isRunning else { return }
      closeMicrophone()
      do { try openMicrophone() } catch { finish() }
    }

    // MARK: Recognition

    private func recognize() {
      guard let recognizer else { return }
      generation += 1
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.requiresOnDeviceRecognition = true
      request.shouldReportPartialResults = true
      request.addsPunctuation = true
      request.taskHint = .dictation
      feed.use(request)
      task = Self.recognize(request, with: recognizer, generation) { [weak self] in
        self?.received($0, of: $1)
      }
    }

    private enum Answer: Sendable {
      /// `closes` is the end of a piece, `ends` that of the request.
      case text(String, closes: Bool, ends: Bool)
      case error(Problem)
    }

    /// Outside the main actor: iOS does not promise a thread for the handler.
    private nonisolated static func recognize(
      _ request: SFSpeechAudioBufferRecognitionRequest, with recognizer: SFSpeechRecognizer,
      _ generation: Int, _ answer: @escaping @MainActor @Sendable (Answer, Int) -> Void
    ) -> SFSpeechRecognitionTask {
      recognizer.recognitionTask(with: request) { @Sendable result, error in
        let received: Answer
        if let result {
          // Since iOS 18 a piece ends with metadata instead of `isFinal`.
          let closes =
            result.isFinal || (result.speechRecognitionMetadata?.speechDuration ?? 0) > 0
          received = .text(
            result.bestTranscription.formattedString, closes: closes, ends: result.isFinal)
        } else if let error {
          received = .error(problem(error as NSError))
        } else {
          return
        }
        DispatchQueue.main.async { answer(received, generation) }
      }
    }

    private nonisolated static func problem(_ error: NSError) -> Problem {
      switch (error.domain, error.code) {
      case ("kAFAssistantErrorDomain", 1110): .noSpeech
      case ("kAFAssistantErrorDomain", 216), ("kLSRErrorDomain", 301): .aborted
      case ("kAFAssistantErrorDomain", 1700): .notAllowed
      case ("kLSRErrorDomain", 102), ("kLSRErrorDomain", 201): .notOnDevice
      default: .unknown
      }
    }

    private func received(_ answer: Answer, of generation: Int) {
      guard generation == self.generation, !isOver else { return }
      switch answer {
      case .text(let text, let closes, let ends):
        // An empty end of a piece would wipe what it said.
        if !text.isEmpty {
          send.yield(.heard(hasFinalPiece ? " " + text : text, isFinal: closes))
          if closes { hasFinalPiece = true }
        }
        guard ends else { return }
        if isFinishing { end() } else { recognize() }
      case .error(let problem):
        // After the microphone closed there is nothing left to say about it.
        if isFinishing { end() } else { fail(problem) }
      }
    }
  }

  /// Where the microphone's sound goes. The audio thread fills it while the main thread changes
  /// the request.
  private final class Feed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?

    func use(_ request: SFSpeechAudioBufferRecognitionRequest) {
      lock.withLock { self.request = request }
    }

    func append(_ buffer: AVAudioPCMBuffer) {
      lock.withLock { request?.append(buffer) }
    }

    func end() {
      lock.withLock {
        request?.endAudio()
        request = nil
      }
    }
  }
#endif
