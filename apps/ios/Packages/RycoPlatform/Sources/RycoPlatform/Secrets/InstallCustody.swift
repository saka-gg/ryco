/// Keychain material that must die with the installation that created it: a port
/// of `apps/mobile/src/platform/installCustody.ts`.
///
/// Keychain items survive deleting the app; the key-value store does not. A
/// missing marker there means an earlier installation left the material, and it
/// is destroyed unread. Destroy first, mark second: a crash in between repeats
/// the destroy and never adopts an old key.
actor InstallCustody {
  private let store: KeyValueStore
  private let markerKey: String
  private let markerValue: String
  private let destroy: @Sendable () async throws -> Void
  private var check: Task<Void, any Error>?

  init(
    store: KeyValueStore, markerKey: String, markerValue: String,
    destroy: @escaping @Sendable () async throws -> Void
  ) {
    self.store = store
    self.markerKey = markerKey
    self.markerValue = markerValue
    self.destroy = destroy
  }

  /// Runs once per process; a failed check runs again on the next call.
  func ensure() async throws {
    if let check { return try await check.value }
    let task = Task { [store, markerKey, markerValue, destroy] in
      if try await store.getItem(markerKey) == markerValue { return }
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
