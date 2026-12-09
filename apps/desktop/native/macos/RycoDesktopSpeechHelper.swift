import AVFoundation
import Foundation
import Speech

/**
 * Dictation on this Mac with Apple Speech (SpeechAnalyzer, macOS 26 or later).
 * One command per launch; desktop main (`desktopSpeech.ts`) runs it and reads
 * the exit code, then one JSON object on stdout:
 *
 *   available                      -> {"locales":["en-US","fr-FR",...]}
 *   transcribe <locale> <wav-path> -> {"text":"..."}
 *
 * `transcribe` first installs the locale's model when it is missing, which may
 * download it. Built for macOS 13 like the app, so an older system launches it
 * and hears `unsupportedOS` instead of a loader error. Failures print one line
 * to stderr. The recording is read from the file and never kept.
 */
private enum ExitCode: Int32 {
  case failure = 1
  case unsupportedLocale = 2
  case unavailable = 3
  case unsupportedOS = 4
  case usage = 64
}

@main
struct RycoDesktopSpeechHelper {
  static func main() async {
    let arguments = Array(CommandLine.arguments.dropFirst())
    guard #available(macOS 26, *) else {
      fail(.unsupportedOS, "Apple Speech needs macOS 26 or later.")
    }
    do {
      switch (arguments.first, arguments.count) {
      case ("available", 1):
        write(["locales": try await SpeechEngine.supportedLocales()])
      case ("transcribe", 3):
        let text = try await SpeechEngine.transcribe(
          arguments[1], file: URL(fileURLWithPath: arguments[2]))
        write(["text": text])
      default:
        fail(.usage, "Usage: available | transcribe <locale> <wav-path>")
      }
    } catch let failure as SpeechEngine.Failure {
      switch failure {
      case .unavailable: fail(.unavailable, failure.localizedDescription)
      case .unsupportedLocale: fail(.unsupportedLocale, failure.localizedDescription)
      case .unknownAssetStatus: fail(.failure, failure.localizedDescription)
      }
    } catch {
      fail(.failure, error.localizedDescription)
    }
  }

  private static func write(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else {
      fail(.failure, "Could not encode the answer.")
    }
    FileHandle.standardOutput.write(data)
  }

  private static func fail(_ code: ExitCode, _ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code.rawValue)
  }
}

// Adapted from AppleTranscriptionImpl.swift in @react-native-ai/apple (MIT, Callstack).
@available(macOS 26, *)
private enum SpeechEngine {
  enum Failure: LocalizedError {
    case unavailable
    case unsupportedLocale(String)
    case unknownAssetStatus

    var errorDescription: String? {
      switch self {
      case .unavailable: return "Speech transcription is not available on this Mac."
      case .unsupportedLocale(let locale): return "Locale not supported: \(locale)"
      case .unknownAssetStatus: return "Unknown speech asset status."
      }
    }
  }

  static func supportedLocales() async throws -> [String] {
    try requireAvailable()
    return await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
  }

  static func transcribe(_ identifier: String, file: URL) async throws -> String {
    try requireAvailable()
    guard
      let locale = await SpeechTranscriber.supportedLocale(
        equivalentTo: Locale(identifier: identifier))
    else {
      throw Failure.unsupportedLocale(identifier)
    }
    let transcriber = makeTranscriber(for: locale)
    try await installAssets(for: transcriber, identifier: identifier)

    let audioFile = try AVAudioFile(forReading: file)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let collector = Task { () throws -> [String] in
      var texts: [String] = []
      for try await result in transcriber.results where result.isFinal {
        let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { texts.append(text) }
      }
      return texts
    }
    do {
      if let lastSampleTime = try await analyzer.analyzeSequence(from: audioFile) {
        try await analyzer.finalizeAndFinish(through: lastSampleTime)
      } else {
        // Nothing to analyze: an empty recording transcribes to nothing.
        await analyzer.cancelAndFinishNow()
      }
      return try await collector.value.joined(separator: " ")
    } catch {
      collector.cancel()
      await analyzer.cancelAndFinishNow()
      _ = try? await collector.value
      throw error
    }
  }

  private static func requireAvailable() throws {
    guard SpeechTranscriber.isAvailable else { throw Failure.unavailable }
  }

  private static func makeTranscriber(for locale: Locale) -> SpeechTranscriber {
    let preset = SpeechTranscriber.Preset.timeIndexedTranscriptionWithAlternatives
    return SpeechTranscriber(
      locale: locale,
      transcriptionOptions: preset.transcriptionOptions,
      reportingOptions: preset.reportingOptions.subtracting([.alternativeTranscriptions]),
      attributeOptions: preset.attributeOptions
    )
  }

  /** The first use of a locale downloads its model; later ones find it installed. */
  private static func installAssets(for transcriber: SpeechTranscriber, identifier: String)
    async throws
  {
    switch await AssetInventory.status(forModules: [transcriber]) {
    case .installed:
      return
    case .supported, .downloading:
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber])
      {
        try await request.downloadAndInstall()
      }
    case .unsupported:
      throw Failure.unsupportedLocale(identifier)
    @unknown default:
      throw Failure.unknownAssetStatus
    }
  }
}
