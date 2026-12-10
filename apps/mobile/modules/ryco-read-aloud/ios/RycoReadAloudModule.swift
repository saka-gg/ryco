import ExpoModulesCore
import Foundation

/// Read aloud for the shared player (`apps/mobile/src/features/readAloud`):
/// the Expo bridge around `ReadAloudSpeaker`, which owns the synthesizer and
/// the audio session. Commands return at once and run in call order on the
/// main queue; how each utterance ended and what iOS did to the audio come
/// back as events.
public final class RycoReadAloudModule: Module {
  private static let utteranceEvent = "onUtterance"
  private static let audioEvent = "onAudioEvent"

  /// Made and used on the main queue only.
  private var speaker: ReadAloudSpeaker?

  public func definition() -> ModuleDefinition {
    Name("RycoReadAloud")

    Events(Self.utteranceEvent, Self.audioEvent)

    Function("speak") { (id: String, text: String, rate: Double, voiceIdentifier: String?) in
      self.onSpeaker { $0.speak(id: id, text: text, rate: Float(rate), voiceIdentifier: voiceIdentifier) }
    }

    Function("pause") {
      self.onSpeaker { $0.pause() }
    }

    Function("resume") {
      self.onSpeaker { $0.resume() }
    }

    Function("stop") {
      self.onSpeaker { $0.stop() }
    }

    // Runs on the module's background queue: the voice list can take a moment the first time.
    AsyncFunction("voices") { () -> [[String: String]] in
      ReadAloudSpeaker.voices().map { voice in
        [
          "identifier": voice.identifier,
          "name": voice.name,
          "language": voice.language,
          "languageName": voice.languageName,
          "quality": voice.quality,
        ]
      }
    }

    OnDestroy {
      let current = self.speaker
      DispatchQueue.main.async {
        current?.stop()
      }
    }
  }

  private func onSpeaker(_ body: @escaping (ReadAloudSpeaker) -> Void) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      body(self.currentSpeaker())
    }
  }

  private func currentSpeaker() -> ReadAloudSpeaker {
    if let speaker { return speaker }
    let made = ReadAloudSpeaker()
    made.onUtterance = { [weak self] id, outcome, message in
      var body: [String: Any] = ["id": id, "state": outcome.rawValue]
      if let message { body["message"] = message }
      self?.sendEvent(Self.utteranceEvent, body)
    }
    made.onAudioEvent = { [weak self] event in
      switch event {
      case .interruptionBegan:
        self?.sendEvent(Self.audioEvent, ["type": "interruptionBegan"])
      case .interruptionEnded(let shouldResume):
        self?.sendEvent(Self.audioEvent, ["type": "interruptionEnded", "shouldResume": shouldResume])
      case .routeLost:
        self?.sendEvent(Self.audioEvent, ["type": "routeLost"])
      }
    }
    speaker = made
    return made
  }
}
