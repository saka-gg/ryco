import Foundation
import RycoPlatform
import RycoRuntime

/// What a development build reads from the environment it is launched with.
/// Any other build ignores it: a released app must not run a script or pair
/// with a node because of how it was started.
struct LaunchOptions {
  /// Loads the core from here instead of from the app (`RYCO_CORE_URL`).
  var coreURL: URL?
  /// Pairs with this link as soon as the core runs (`RYCO_PAIRING_URL`).
  var pairingLink: String?
  /// What the camera "sees" when a code is scanned: a simulator has no camera. The text itself
  /// (`RYCO_SCANNED_CODE`), or for one that is not valid for long, where to read it at that moment
  /// (`RYCO_SCANNED_CODE_URL`).
  var scannedCode: ScannedCode?
  /// The Hub to use instead of the build's (`RYCO_HUB_URL` and `RYCO_HUB_RELYING_PARTY`).
  var hub: CoreConfiguration.Hub?
  /// Starts as a new install would (`RYCO_ERASE_SAVED_STATE`).
  var erasesSavedState = false
  /// What "Choose Files" takes instead of asking (`RYCO_PICKED_FILES`, paths apart by a line
  /// break): a UI test cannot reach into the system's picker.
  var pickedFiles: [URL] = []
  /// How long a picked file takes to arrive (`RYCO_SLOW_COPY`, in seconds), as one from iCloud
  /// does.
  var copyDelay: Duration?

  /// What the phone hears instead of its microphone (`RYCO_DICTATION`; `ScriptedDictation` says
  /// how it is written): a simulator has no ears.
  var dictation: (any DictationService)?
  /// Replies are read without a sound (`RYCO_SILENT_VOICE`).
  var readsSilently = false

  func waitBeforeCopying() async throws {
    if let copyDelay { try await Task.sleep(for: copyDelay) }
  }

  static var current: LaunchOptions {
    #if DEBUG
      // `scripts/run.sh` passes an empty value for what it was not given.
      let environment = ProcessInfo.processInfo.environment.filter { !$0.value.isEmpty }
      return LaunchOptions(
        coreURL: environment["RYCO_CORE_URL"].flatMap(URL.init(string:)),
        pairingLink: environment["RYCO_PAIRING_URL"],
        scannedCode: environment["RYCO_SCANNED_CODE"].map { .text($0) }
          ?? environment["RYCO_SCANNED_CODE_URL"].flatMap(URL.init(string:)).map { .from($0) },
        hub: environment["RYCO_HUB_URL"].map {
          .init(baseURL: $0, relyingParty: environment["RYCO_HUB_RELYING_PARTY"] ?? "")
        },
        erasesSavedState: environment["RYCO_ERASE_SAVED_STATE"] != nil,
        pickedFiles: (environment["RYCO_PICKED_FILES"] ?? "").split(separator: "\n")
          .map { URL(filePath: String($0)) },
        copyDelay: environment["RYCO_SLOW_COPY"].flatMap(Double.init).map { .seconds($0) },
        dictation: environment["RYCO_DICTATION"].map { ScriptedDictation($0) },
        readsSilently: environment["RYCO_SILENT_VOICE"] != nil)
    #else
      return LaunchOptions()
    #endif
  }
}

enum ScannedCode {
  case text(String)
  case from(URL)

  func read() async -> String? {
    switch self {
    case .text(let text): text
    case .from(let url):
      (try? await URLSession.shared.data(from: url)).map { String(decoding: $0.0, as: UTF8.self) }
    }
  }
}
