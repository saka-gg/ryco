import RycoPlatform
import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// Dictation into a real field through the app's own core; only the phone's ears are scripted.
@MainActor @Suite(.serialized) struct DictationTests {
  private let window: TestWindow

  init() throws { window = try TestWindow(Color.clear) }

  /// Remembers whether the microphone was let go.
  private final class Ears: DictationService {
    final class Recording: DictationRecording {
      let events: AsyncStream<DictationRecordingEvent>
      let send: AsyncStream<DictationRecordingEvent>.Continuation
      var onLevel: ((Float) -> Void)?
      var locale: String?
      private(set) var isFinished = false
      private(set) var isCancelled = false

      init() { (events, send) = AsyncStream.makeStream() }
      func start(locale: String) { self.locale = locale }
      func finish() { isFinished = true }
      func cancel() {
        isCancelled = true
        end()
      }

      func hear(_ text: String, isFinal: Bool = false) { send.yield(.heard(text, isFinal: isFinal)) }
      func end() {
        send.yield(.ended)
        send.finish()
      }
    }

    var isAllowed = true
    var onDevice = ["en-US"]
    var takesItsTime = false
    private(set) var isAsked = false
    private(set) var recording: Recording?

    func requestPermission() async -> Bool { isAllowed }
    func onDeviceLocales(for languages: [String]) async -> [String] {
      isAsked = true
      // As the system's own calls, it does not hear that it was cancelled.
      while takesItsTime { await Task.yield() }
      return onDevice
    }
    func makeRecording() -> any DictationRecording {
      let made = Recording()
      recording = made
      return made
    }
  }

  @MainActor private final class Composer {
    let ears = Ears()
    let field = ComposerField()
    let view = ComposerTextView()
    let dictation: ComposerDictation
    private let following: Task<Void, Never>

    init(_ window: TestWindow, text: String, caret: Int) async throws {
      let file = try #require(Bundle.main.url(forResource: "ryco-core", withExtension: "js"))
      let core = RycoCore(configuration: ScriptedCore.configuration(file), services: .inMemory())
      await core.start()
      window.window.addSubview(view)
      field.attach(view)
      let dictation = ComposerDictation(
        core: core, field: field, environmentId: "e", threadId: "t", speech: ears)
      self.dictation = dictation
      field.onEdit = { [weak dictation] changed in if changed { dictation?.fieldDidChange() } }
      // As the composer's view does.
      following = Task { [weak dictation] in
        while !Task.isCancelled, let current = dictation {
          current.follow()
          try? await Task.sleep(for: .milliseconds(5))
        }
      }
      try await eventually("The topic never came.") { dictation.store.state != nil }
      field.show(text, cursor: caret)
    }

    deinit { following.cancel() }

    func stopFollowing() { following.cancel() }

    var state: VoiceDictationTopic.State? { dictation.store.state }

    func listen() async throws -> Ears.Recording {
      dictation.start()
      try await eventually("It never recorded.") { self.ears.recording?.locale != nil }
      let recording = try #require(ears.recording)
      recording.send.yield(.listening)
      try await eventually("It never listened.") { self.state?.phase == .listening }
      return recording
    }
  }

  @Test func wordsGoWhereTheCaretWasAndTheLastOnesStillArrive() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "Fix now", caret: 3)
    let recording = try await composer.listen()
    #expect(recording.locale == "en-US")
    recording.hear("the bill")
    try await eventually("The first words are missing.") { composer.view.source == "Fix the bill now" }
    #expect(composer.field.selection.location == 12)
    recording.hear("the build", isFinal: true)
    try await eventually("They were not corrected.") { composer.field.text == "Fix the build now" }

    composer.dictation.finish()
    try await eventually("The microphone stayed on.") { recording.isFinished }
    recording.hear(" and test it", isFinal: true)
    recording.end()
    try await eventually("The last words are missing.") {
      composer.field.text == "Fix the build and test it now" && composer.state?.phase == .idle
    }
  }

  @Test func cancellingGivesTheTextBackAndLetsGoOfTheMicrophoneAtOnce() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "Fix now", caret: 3)
    let recording = try await composer.listen()
    recording.hear("the build")
    try await eventually("The words are missing.") { composer.field.text == "Fix the build now" }
    composer.dictation.cancel()
    #expect(recording.isCancelled)
    try await eventually("The words stayed.") {
      composer.field.text == "Fix now" && composer.state?.phase == .idle
    }
  }

  @Test func typingEndsItAndNothingTypedIsLost() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    let recording = try await composer.listen()
    recording.hear("Fix the build")
    try await eventually("The words are missing.") { composer.field.text == "Fix the build" }
    composer.view.insertText("!")
    #expect(recording.isCancelled)
    recording.hear("Fix the build please", isFinal: true)
    try await eventually("It goes on.") { composer.state?.phase == .idle }
    try await Task.sleep(for: .milliseconds(200))
    #expect(composer.field.text == "Fix the build!")
  }

  @Test func leavingTheAppKeepsTheWordsAndLetsGoOfTheMicrophoneAtOnce() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    let recording = try await composer.listen()
    recording.hear("Fix the build")
    try await eventually("The words are missing.") { composer.field.text == "Fix the build" }
    composer.dictation.keep()
    #expect(recording.isCancelled)
    try await eventually("It goes on.") { composer.state?.phase == .idle }
    #expect(composer.field.text == "Fix the build")
  }

  @Test func aCallKeepsTheWordsAndIsNoError() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    let recording = try await composer.listen()
    recording.hear("Fix the build")
    // What the recorder makes of an interruption: it closes the microphone and ends.
    recording.end()
    try await eventually("It goes on, or the words are missing.") {
      composer.state?.phase == .idle && composer.field.text == "Fix the build"
    }
  }

  /// Its view is gone, so nothing follows the core any more; only the microphone counts.
  @Test func leavingWhileThePhoneIsStillAskedOpensNoMicrophone() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    composer.ears.takesItsTime = true
    composer.dictation.start()
    try await eventually("It never asked.") { composer.ears.isAsked }
    composer.stopFollowing()
    composer.dictation.keep()
    composer.ears.takesItsTime = false
    try await Task.sleep(for: .milliseconds(300))
    #expect(composer.ears.recording == nil)
  }

  @Test func withoutPermissionItSaysSoAndRecordsNothing() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "Fix", caret: 3)
    composer.ears.isAllowed = false
    composer.dictation.start()
    try await eventually("It said nothing.") { composer.state?.phase == .error }
    #expect(composer.state?.settingsLabel != nil)
    #expect(composer.ears.recording == nil)
    #expect(composer.field.text == "Fix")
    composer.dictation.dismissError()
    try await eventually("The notice stayed.") { composer.state?.phase == .idle }
  }

  @Test func aLanguageThePhoneDoesNotKnowIsRefusedBeforeAnythingIsRecorded() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    composer.ears.onDevice = ["tlh"]
    composer.dictation.start()
    try await eventually("It said nothing.") { composer.state?.phase == .error }
    #expect(composer.ears.recording == nil)
    #expect(composer.state?.settingsLabel == nil)
  }

  @Test func aSecondTapStartsNothingElse() async throws {
    defer { window.close() }
    let composer = try await Composer(window, text: "", caret: 0)
    let recording = try await composer.listen()
    composer.dictation.start()
    try await Task.sleep(for: .milliseconds(200))
    #expect(composer.ears.recording === recording)
    #expect(composer.state?.phase == .listening)
  }
}
