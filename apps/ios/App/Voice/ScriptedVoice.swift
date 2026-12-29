#if DEBUG
  import Foundation
  import RycoPlatform

  /// Dictation as a script tells it, for tests: the phone's answers and what somebody says, one
  /// line each, half a second apart.
  ///
  ///     refused               neither the microphone nor recognition is allowed
  ///     languages de-DE       those the phone recognizes by itself; without the line, every one
  ///     hear Fix the          words that may still change
  ///     final Fix the build.  the last text of a piece of speech
  ///     wait 3                seconds of silence
  ///     fail                  the microphone is lost
  ///     call                  a phone call: what was said is kept
  ///     last  and test it.    what is still worked out after the microphone closed, with its space
  @MainActor struct ScriptedDictation: DictationService {
    private let lines: [(word: Substring, rest: String)]
    private let pause: Duration

    nonisolated init(_ script: String, pause: Duration = .milliseconds(500)) {
      lines = script.split(separator: "\n").map { line in
        let parts = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        return (parts[0], parts.count > 1 ? String(parts[1]) : "")
      }
      self.pause = pause
    }

    func requestPermission() async -> Bool { !lines.contains { $0.word == "refused" } }

    func onDeviceLocales(for languages: [String]) async -> [String] {
      guard let line = lines.first(where: { $0.word == "languages" }) else {
        // The keyboard is whichever was used last on this simulator.
        return languages
      }
      return line.rest.split(separator: ",").map(String.init)
    }

    func makeRecording() -> any DictationRecording { Recording(lines: lines, pause: pause) }

    private final class Recording: DictationRecording {
      let events: AsyncStream<DictationRecordingEvent>
      var onLevel: ((Float) -> Void)?

      private let send: AsyncStream<DictationRecordingEvent>.Continuation
      private let lines: [(word: Substring, rest: String)]
      private let pause: Duration
      private var telling: Task<Void, Never>?
      private var measuring: Task<Void, Never>?

      init(lines: [(word: Substring, rest: String)], pause: Duration) {
        (self.lines, self.pause) = (lines, pause)
        (events, send) = AsyncStream.makeStream()
      }

      func start(locale: String) {
        send.yield(.listening)
        measuring = Task { [weak self] in
          for step in 0... {
            guard !Task.isCancelled, let self else { return }
            onLevel?(Float(0.5 + 0.45 * sin(Double(step) * 0.9) * cos(Double(step) * 0.23)))
            try? await Task.sleep(for: .milliseconds(80))
          }
        }
        telling = Task { [weak self, lines, pause] in
          for (word, rest) in lines {
            try? await Task.sleep(for: word == "wait" ? .seconds(Double(rest) ?? 1) : pause)
            guard !Task.isCancelled, let self else { return }
            switch word {
            case "hear": send.yield(.heard(rest, isFinal: false))
            case "final": send.yield(.heard(rest, isFinal: true))
            case "fail":
              send.yield(.failed(.noMicrophone))
              end()
            case "call": finish()
            default: break
            }
          }
        }
      }

      func finish() {
        stop()
        let last = lines.first { $0.word == "last" }?.rest
        Task { [weak self, pause] in
          try? await Task.sleep(for: pause)
          guard let self else { return }
          if let last { send.yield(.heard(last, isFinal: true)) }
          end()
        }
      }

      func cancel() { end() }

      private func stop() {
        telling?.cancel()
        measuring?.cancel()
      }

      private func end() {
        stop()
        send.yield(.ended)
        send.finish()
      }
    }
  }

  /// Says nothing, for as long as saying it would take.
  @MainActor final class SilentVoice: ReplySpeaking {
    var onUtterance: ((String, ReadAloudSpeaker.UtteranceOutcome) -> Void)?
    var onAudioEvent: ((ReadAloudSpeaker.AudioEvent) -> Void)?

    private var current: (id: String, left: Duration)?
    private var saying: Task<Void, Never>?

    func speak(
      id: String, text: String, rate: Float, voiceIdentifier: String?, language: String?
    ) {
      // About fifteen characters a second at the usual rate of 0.5.
      current = (id, .seconds(Double(text.count) / 15 * 0.5 / Double(max(0.1, rate))))
      resume()
    }

    func pause() { saying?.cancel() }

    func resume() {
      saying?.cancel()
      guard let current else { return }
      saying = Task { [weak self] in
        try? await Task.sleep(for: current.left)
        guard !Task.isCancelled, let self else { return }
        self.current = nil
        onUtterance?(current.id, .finished)
      }
    }

    func stop() {
      saying?.cancel()
      current = nil
    }
  }
#endif
