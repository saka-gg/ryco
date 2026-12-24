import AVFoundation
import Testing

@testable import RycoPlatform

/// The rules around the synthesizer. That iOS really speaks, ducks music and
/// reports interruptions has to be tried on a phone.
@MainActor @Suite struct ReadAloudSpeakerTests {
  private final class Engine: SpeechEngine {
    var onEnd: ((ObjectIdentifier, SpeechEnd) -> Void)?
    var isSpeaking = false
    var isPaused = false
    var spoken: [AVSpeechUtterance] = []

    func speak(_ utterance: AVSpeechUtterance) {
      spoken.append(utterance)
      isSpeaking = true
    }

    func pauseSpeaking() { isPaused = true }
    func continueSpeaking() { isPaused = false }

    func stopSpeaking() { end(.cancelled) }

    func end(_ end: SpeechEnd) {
      isSpeaking = false
      isPaused = false
      onEnd?(ObjectIdentifier(spoken.last!), end)
    }
  }

  private final class Session: SpeechAudioSession {
    struct Refused: LocalizedError { var errorDescription: String? { "On a call" } }

    var onSignal: ((SpeechAudioSignal) -> Void)?
    var refuses = false
    var active = false

    func activate() throws {
      if refuses { throw Refused() }
      active = true
    }

    func deactivate() { active = false }
  }

  private final class Engines { var made: [Engine] = [] }

  @MainActor private final class Fixture {
    private let engineLog = Engines()
    var engines: [Engine] { engineLog.made }
    let session = Session()
    var ends: [String] = []
    var events: [ReadAloudSpeaker.AudioEvent] = []
    let speaker: ReadAloudSpeaker
    var engine: Engine { engines.last! }

    init() {
      speaker = ReadAloudSpeaker(session: session, deactivationDelay: .milliseconds(1)) {
        [engineLog] in
        let engine = Engine()
        engineLog.made.append(engine)
        return engine
      }
      speaker.onUtterance = { [unowned self] in self.ends.append("\($0) \($1)") }
      speaker.onAudioEvent = { [unowned self] in self.events.append($0) }
    }

    func waitUntilInactive() async throws {
      for _ in 0..<2000 where session.active { try await Task.sleep(for: .milliseconds(1)) }
      #expect(!session.active)
    }
  }

  @Test func readsAndHandsTheSessionBack() async throws {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "Hello", rate: 9)
    #expect(f.session.active)
    #expect(f.engine.spoken[0].rate == AVSpeechUtteranceMaximumSpeechRate)
    f.engine.end(.finished)
    #expect(f.ends == ["a finished"])
    try await f.waitUntilInactive()
  }

  @Test func theNextSegmentReplacesTheOneBeingRead() {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    f.speaker.speak(id: "b", text: "Two", rate: 0.5)
    f.engine.end(.finished)
    #expect(f.ends == ["a cancelled", "b finished"])
  }

  @Test func theHandlerMaySpeakAgainAtOnce() {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    f.speaker.onUtterance = { id, outcome in
      f.ends.append("\(id) \(outcome)")
      if id == "a" { f.speaker.speak(id: "c", text: "Three", rate: 0.5) }
    }
    f.speaker.speak(id: "b", text: "Two", rate: 0.5)
    f.engine.end(.finished)
    #expect(f.ends == ["a cancelled", "b cancelled", "c finished"])
  }

  @Test func pauseKeepsThePlace() async throws {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    f.speaker.pause()
    #expect(f.engine.isPaused)
    try await f.waitUntilInactive()
    f.speaker.resume()
    #expect(!f.engine.isPaused)
    #expect(f.session.active)
    #expect(f.engine.spoken.count == 1)
  }

  @Test func aSegmentDroppedByAnInterruptionIsReadAgain() {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    f.session.onSignal?(.interruptionBegan)
    f.engine.end(.cancelled)
    #expect(f.ends.isEmpty)
    f.session.onSignal?(.interruptionEnded(shouldResume: true))
    f.speaker.resume()
    #expect(f.engine.spoken.map(\.speechString) == ["One", "One"])
    f.engine.end(.finished)
    #expect(f.ends == ["a finished"])
    #expect(f.events == [.interruptionBegan, .interruptionEnded(shouldResume: true)])
  }

  @Test func unpluggedHeadphonesPause() {
    let f = Fixture()
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    f.session.onSignal?(.routeLost)
    #expect(f.engine.isPaused)
    #expect(f.events == [.routeLost])
  }

  @Test func failures() {
    let f = Fixture()
    f.session.refuses = true
    f.speaker.speak(id: "a", text: "One", rate: 0.5)
    #expect(f.engine.spoken.isEmpty)
    f.session.refuses = false
    f.speaker.speak(id: "b", text: "Two", rate: 0.5)
    f.engine.end(.cancelled)
    f.speaker.speak(id: "c", text: "Three", rate: 0.5)
    f.session.onSignal?(.mediaServicesReset)
    #expect(f.engines.count == 2)
    f.speaker.speak(id: "d", text: "Four", rate: 0.5)
    #expect(f.engine.spoken.count == 1)
    #expect(
      f.ends == [
        #"a failed(message: "On a call")"#, #"b failed(message: "The system stopped speech.")"#,
        #"c failed(message: "Audio services restarted.")"#,
      ])
  }
}
