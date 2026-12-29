import Foundation
import Speech

/// The only place that makes a recognizer or a request, so that no sound can reach a server: a
/// recognizer that would need one is not handed out, and every request demands recognition on the
/// device, which has iOS refuse it otherwise.
enum OnDeviceSpeech {
  /// Nil when the phone cannot recognize this locale by itself.
  static func recognizer(for locale: Locale) -> SFSpeechRecognizer? {
    guard let recognizer = SFSpeechRecognizer(locale: locale),
      recognizer.supportsOnDeviceRecognition
    else { return nil }
    return recognizer
  }

  static func request() -> SFSpeechAudioBufferRecognitionRequest {
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.taskHint = .dictation
    return request
  }

  /// The locales of these languages (and English) that this phone recognizes by itself.
  /// Asking about one takes iOS a moment, so only those that can be chosen are asked about.
  @concurrent static func locales(for languages: [String]) async -> [String] {
    let wanted = Set(
      (languages + ["en"]).compactMap { Locale(identifier: $0).language.languageCode })
    return SFSpeechRecognizer.supportedLocales()
      .filter { $0.language.languageCode.map(wanted.contains) ?? false }
      .filter { recognizer(for: $0) != nil }
      .map { $0.identifier(.bcp47) }
      .sorted()
  }
}
