/// What dictation needs of the phone. The app has one that records; a test brings its own, since
/// a simulator has neither a microphone to speak into nor a recognizer that hears.
@MainActor public protocol DictationService {
  /// Asks for the microphone and speech recognition; iOS shows each question once.
  func requestPermission() async -> Bool
  /// The locales of these languages (and English) that are recognized on this phone.
  func onDeviceLocales(for languages: [String]) async -> [String]
  func makeRecording() -> any DictationRecording
}

/// Speech turned into text, once: from `start` to `ended`.
///
/// `heard` says which text was the last of a piece of speech; a later piece brings the space
/// before it along.
@MainActor public protocol DictationRecording: AnyObject {
  var events: AsyncStream<DictationRecordingEvent> { get }
  /// How loud it is, from 0 to 1, about twelve times a second.
  var onLevel: ((Float) -> Void)? { get set }
  func start(locale: String)
  /// Closes the microphone and waits for the last words.
  func finish()
  /// Closes the microphone at once, without the last words.
  func cancel()
}

public enum DictationRecordingEvent: Equatable, Sendable {
  /// The microphone is open.
  case listening
  case heard(String, isFinal: Bool)
  /// `ended` still follows.
  case failed(DictationProblem)
  case ended
}

public enum DictationProblem: Sendable {
  case aborted, noSpeech, notAllowed, noMicrophone, notOnDevice, unknown
}
