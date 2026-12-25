import Foundation
import RycoPush

/// The device-only keychain namespace of the relay encryption keys and trust
/// records (`docs/relay-e2ee-protocol.md` §6.3), on the items
/// `apps/mobile/src/platform/e2eeSecureStore.ts` writes.
///
/// Before the first access of a process it checks that this installation made
/// the material, and destroys the whole namespace otherwise. The Expo app's
/// marker counts, so an app update keeps every verified machine.
///
/// Make one per app: each instance checks for itself, and two of them racing on
/// a new installation could destroy a key the other just saved.
public struct E2eeSecureStore: Sendable {
  /// Every name in the namespace: the purge must reach all of them.
  public enum Key: String, CaseIterable, Sendable {
    case agreementSecret = "ryco.e2ee.agreementKey.v1"
    case trustDocument = "ryco.e2ee.trustDocument.v1"
    case clientPrekeyRecord = "ryco.e2ee.clientPrekeyCertificate.v1"
    case accountEnrollmentId = "ryco.e2ee.accountEnrollmentId.v1"
    case accountTrustDocument = "ryco.e2ee.accountTrustDocument.v1"
  }

  /// Names no key, service or keychain status, on purpose.
  public struct Failure: Error, Equatable {}

  static let keychainService = "ryco.e2ee.v1"
  static let installMarkerKey = "ryco.e2ee.install.v1"
  static let installMarkerValue = "1"

  private let items: ExpoKeychainItems
  private let worker: SerialWorker
  private let custody: InstallCustody

  /// `keyValueStore` holds the install marker and must be the app's own store.
  public init(keyValueStore: KeyValueStore) {
    self.init(keyValueStore: keyValueStore, keychain: SystemKeychain())
  }

  init(keyValueStore: KeyValueStore, keychain: any KeychainBackend) {
    let items = ExpoKeychainItems(service: Self.keychainService, keychain: keychain)
    let worker = SerialWorker(label: "dev.ryco.platform.e2ee-secrets")
    self.items = items
    self.worker = worker
    custody = InstallCustody(
      store: keyValueStore, markerKey: Self.installMarkerKey, markerValue: Self.installMarkerValue,
      isForeign: { $0 != Self.installMarkerValue }
    ) {
      try await worker.run { try Self.destroyAll(items) }
    }
  }

  public func get(_ key: Key) async throws -> String? {
    try await bounded { try $0.get(key.rawValue) }
  }

  public func set(_ key: Key, _ value: String) async throws {
    try await bounded { try $0.set(key.rawValue, value) }
  }

  public func remove(_ key: Key) async throws {
    try await bounded { try $0.delete(key.rawValue) }
  }

  /// Destroys every entry, without reading any.
  public func destroy() async throws {
    try await bounded { try Self.destroyAll($0) }
  }

  private static func destroyAll(_ items: ExpoKeychainItems) throws {
    for key in Key.allCases { try items.delete(key.rawValue) }
  }

  private func bounded<Output: Sendable>(
    _ operation: @escaping @Sendable (ExpoKeychainItems) throws -> Output
  ) async throws -> Output {
    do {
      try await custody.ensure()
      return try await worker.run { [items] in try operation(items) }
    } catch {
      throw Failure()
    }
  }
}
