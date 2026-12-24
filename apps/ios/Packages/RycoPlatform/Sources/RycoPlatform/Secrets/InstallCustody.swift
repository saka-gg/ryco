/// Keychain material that must die with the installation that created it: a port
/// of `apps/mobile/src/platform/installCustody.ts`.
///
/// Keychain items survive deleting the app; the key-value store does not. What is
/// there under the marker's key says whether an earlier installation left the
/// material; if so it is destroyed unread. Destroy first, mark second: a crash in between repeats
/// the destroy and never adopts an old key.
actor InstallCustody {
  private let store: KeyValueStore
  private let markerKey: String
  private let markerValue: String
  private let isForeign: @Sendable (String?) -> Bool
  private let destroy: @Sendable () async throws -> Void
  private var check: Task<Void, any Error>?

  init(
    store: KeyValueStore, markerKey: String, markerValue: String,
    isForeign: @escaping @Sendable (String?) -> Bool,
    destroy: @escaping @Sendable () async throws -> Void
  ) {
    self.store = store
    self.markerKey = markerKey
    self.markerValue = markerValue
    self.isForeign = isForeign
    self.destroy = destroy
  }

  /// Runs once per process; a failed check runs again on the next call.
  func ensure() async throws {
    if let check { return try await check.value }
    let task = Task { [store, markerKey, markerValue, isForeign, destroy] in
      guard isForeign(try await store.getItem(markerKey)) else { return }
      try await destroy()
      try await store.setItem(markerKey, markerValue)
    }
    check = task
    do {
      try await task.value
    } catch {
      if check == task { check = nil }
      throw error
    }
  }
}
