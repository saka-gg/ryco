import AVFoundation

/// A voice installed on this device.
public struct DeviceVoice: Hashable, Sendable {
  public enum Quality: Sendable { case standard, enhanced, premium }

  /// What `ReadAloudSpeaker` takes.
  public let id: String
  public let name: String
  /// In the device's own language.
  public let language: String
  public let quality: Quality

  /// Every voice but the novelty ones, by language and name. The first call loads them, which
  /// takes a moment, so it does not belong on the main thread.
  public static func installed(in locale: Locale = .current) -> [DeviceVoice] {
    AVSpeechSynthesisVoice.speechVoices()
      .filter { !$0.voiceTraits.contains(.isNoveltyVoice) }
      .map { voice in
        DeviceVoice(
          id: voice.identifier, name: voice.name,
          language: locale.localizedString(forIdentifier: voice.language) ?? voice.language,
          quality: Quality(voice.quality))
      }
      .sorted {
        let order = $0.language.localizedStandardCompare($1.language)
        return order == .orderedSame
          ? $0.name.localizedStandardCompare($1.name) == .orderedAscending
          : order == .orderedAscending
      }
  }

  #if os(iOS)
    /// After the person added or removed one.
    public static var changes: NotificationCenter.Notifications {
      NotificationCenter.default.notifications(
        named: AVSpeechSynthesizer.availableVoicesDidChangeNotification)
    }
  #endif
}

extension DeviceVoice.Quality {
  init(_ quality: AVSpeechSynthesisVoiceQuality) {
    self =
      switch quality {
      case .premium: .premium
      case .enhanced: .enhanced
      default: .standard
      }
  }
}
