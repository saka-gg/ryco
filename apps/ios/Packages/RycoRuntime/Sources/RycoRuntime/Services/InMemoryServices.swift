import CryptoKit
import Foundation
import Synchronization

/// Services that forget everything when the process ends: for tests, previews
/// and the app until the real ones are wired in.
extension PlatformServices {
  public static func inMemory(
    appPhase: any AppPhaseSource = CurrentValueSource(HostAppPhase.active),
    networkPath: any NetworkPathSource = CurrentValueSource(
      HostNetworkPathSignal(online: true, path: nil))
  ) -> PlatformServices {
    PlatformServices(
      storage: InMemoryKeyValueStorage(),
      secrets: InMemorySecretStorage(),
      deviceKey: InMemoryDeviceKeySigner(),
      authorizationBrowser: UnavailableAuthorizationBrowser(),
      attachments: InMemoryAttachmentFiles(),
      appPhase: appPhase,
      networkPath: networkPath
    )
  }
}

public actor InMemoryKeyValueStorage: KeyValueStorage {
  private var values: [String: String]

  public init(_ values: [String: String] = [:]) {
    self.values = values
  }

  public func value(forKey key: String) -> String? { values[key] }
  public func setValue(_ value: String, forKey key: String) { values[key] = value }
  public func removeValue(forKey key: String) { values[key] = nil }
}

public actor InMemorySecretStorage: SecretStorage {
  private var secrets: [String: String] = [:]

  public init() {}

  public func secret(forKey key: String) -> String? { secrets[key] }
  public func setSecret(_ secret: String, forKey key: String) -> Bool {
    secrets[key] = secret
    return true
  }
  public func removeSecret(forKey key: String) { secrets[key] = nil }
}

public struct InMemoryDeviceKeySigner: DeviceKeySigner {
  private let key = P256.Signing.PrivateKey()

  public init() {}

  public let isHardwareBacked = false
  public func publicKey() -> Data { key.publicKey.x963Representation }
  public func signature(for message: Data) throws -> Data {
    try key.signature(for: message).rawRepresentation
  }
}

/// Holds files, but reaches no machine.
public actor InMemoryAttachmentFiles: AttachmentFiles {
  private var files: [String: Data] = [:]

  public init() {}

  public func read(_ reference: String) throws -> HostAttachmentsReadCall.Result {
    guard let data = files[reference] else { throw HostServiceError.unreadable }
    return .init(mimeType: "application/octet-stream", base64: data.base64EncodedString())
  }
  public func save(_ data: Data, name: String) -> String {
    let reference = "\(UUID().uuidString)/\(name)"
    files[reference] = data
    return reference
  }
  public func upload(
    _ upload: HostAttachmentsUploadCall, progress: @escaping @Sendable (Double) -> Void
  ) throws -> HostAttachmentsUploadCall.Result { throw URLError(.notConnectedToInternet) }
  public func keepOnly(_ references: [String]) {}
}

/// Answers every request as a person who closed the sheet would.
public struct UnavailableAuthorizationBrowser: AuthorizationBrowser {
  public init() {}

  public func open(_ url: URL, callback: URL) -> HostAuthorizationBrowserOpenCall.Result {
    .init(outcome: .dismiss, url: nil)
  }
}

/// A value anybody may set and any number of readers follow.
public final class CurrentValueSource<Value: Sendable & Equatable>: Sendable {
  private struct State {
    var value: Value
    var readers: [UUID: AsyncStream<Value>.Continuation] = [:]
  }

  private let state: Mutex<State>

  public init(_ value: Value) {
    state = Mutex(State(value: value))
  }

  public func set(_ value: Value) {
    state.withLock { state in
      guard state.value != value else { return }
      state.value = value
      for reader in state.readers.values { reader.yield(value) }
    }
  }

  public func values() -> AsyncStream<Value> {
    let (stream, continuation) = AsyncStream<Value>.makeStream()
    let id = UUID()
    continuation.onTermination = { [weak self] _ in
      self?.state.withLock { $0.readers[id] = nil }
    }
    state.withLock { state in
      state.readers[id] = continuation
      continuation.yield(state.value)
    }
    return stream
  }
}

extension CurrentValueSource: AppPhaseSource where Value == HostAppPhase {
  public func phases() -> AsyncStream<HostAppPhase> { values() }
}

extension CurrentValueSource: NetworkPathSource where Value == HostNetworkPathSignal {
  public func paths() -> AsyncStream<HostNetworkPathSignal> { values() }
}
