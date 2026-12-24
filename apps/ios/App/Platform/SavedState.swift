#if DEBUG
  import Foundation
  import RycoPush
  import Security

  /// What the app keeps on this phone.
  enum SavedState {
    /// Forgets all of it, for a test that starts as a new install. Deleting the
    /// app would not do: the Keychain outlives it.
    static func erase() {
      SecItemDelete([kSecClass as String: kSecClassGenericPassword] as CFDictionary)
      try? FileManager.default.removeItem(at: .documentsDirectory.appending(path: "SQLite"))
      try? FileManager.default.removeItem(
        at: .applicationSupportDirectory.appending(path: "Attachments"))
      AlertExcerptStore.fromMainBundle()?.removeAll()
    }
  }
#endif
