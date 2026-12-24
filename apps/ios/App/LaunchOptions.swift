import Foundation

/// What a development build reads from the environment it is launched with.
/// Any other build ignores it: a released app must not run a script or pair
/// with a node because of how it was started.
struct LaunchOptions {
  /// Loads the core from here instead of from the app (`RYCO_CORE_URL`).
  var coreURL: URL?
  /// Pairs with this link as soon as the core runs (`RYCO_PAIRING_URL`).
  var pairingLink: String?
  /// What the camera "sees" when a pairing code is scanned (`RYCO_SCANNED_CODE`): a simulator
  /// has no camera.
  var scannedCode: String?
  /// Starts as a new install would (`RYCO_ERASE_SAVED_STATE`).
  var erasesSavedState = false

  static var current: LaunchOptions {
    #if DEBUG
      // `scripts/run.sh` passes an empty value for what it was not given.
      let environment = ProcessInfo.processInfo.environment.filter { !$0.value.isEmpty }
      return LaunchOptions(
        coreURL: environment["RYCO_CORE_URL"].flatMap(URL.init(string:)),
        pairingLink: environment["RYCO_PAIRING_URL"],
        scannedCode: environment["RYCO_SCANNED_CODE"],
        erasesSavedState: environment["RYCO_ERASE_SAVED_STATE"] != nil)
    #else
      return LaunchOptions()
    #endif
  }
}
