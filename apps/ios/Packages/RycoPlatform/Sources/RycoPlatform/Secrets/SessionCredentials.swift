import Foundation
import os

/// `SessionCredentialsService` in bearer mode: the Hub session token, readable
/// synchronously from memory and mirrored to the keychain. A port of
/// `apps/mobile/src/platform/sessionCredentials.ts`, on the same item.
///
/// Errors never carry the token.
public final class SessionCredentials: Sendable {
  public static let tokenKey = "ryco.hostedHub.sessionToken"

  public enum Failure: Error, Equatable {
    /// The keychain could not be read. Not an absent session: try again after unlock.
    case storeUnavailable
    case notCleared
  }

  private struct State {
    var csrfToken: String?
    var bearerToken: String?
    /// Counts token changes, so slower work can tell that it is out of date.
    var revision = 0
    /// Memory was set on purpose, so the saved token no longer has a say. Reading
    /// it anyway could bring back an old one whose replacement is still queued.
    var settled = false
    var hydration: Task<Void, any Error>?
    /// The last queued keychain write. Writes land in call order, or a slow save
    /// could land after the removal of a sign-out and bring the session back.
    var lastWrite: Task<Void, Never>?
  }

  private let secrets: SecretStore
  private let state = OSAllocatedUnfairLock(initialState: State())

  public init(secrets: SecretStore) {
    self.secrets = secrets
  }

  /// Kept because the contract has it; bearer mode sends no CSRF header.
  public var csrfToken: String? {
    get { state.withLock { $0.csrfToken } }
    set { state.withLock { $0.csrfToken = newValue } }
  }

  public func readBearerToken() -> String? {
    state.withLock { $0.bearerToken }
  }

  /// Takes effect in memory at once. A failed save only costs a new sign-in.
  public func writeBearerToken(_ token: String?) {
    state.withLock { state in
      state.revision += 1
      state.settled = true
      state.bearerToken = token
      enqueue(&state) { [secrets] in
        if let token {
          _ = await secrets.set(Self.tokenKey, token)
        } else {
          try? await secrets.remove(Self.tokenKey)
        }
      }
    }
  }

  /// Clears memory and the keychain; returns once the removal has landed.
  public func clearBearerToken() async throws {
    let removal = state.withLock { state in
      state.revision += 1
      state.settled = true
      state.bearerToken = nil
      return enqueue(&state) { [secrets] in
        do {
          try await secrets.remove(Self.tokenKey)
          return true
        } catch {
          return false
        }
      }
    }
    guard await removal.value else { throw Failure.notCleared }
  }

  /// Saves a new token and reads it back before anyone sees it. False when it
  /// did not stick or a newer change overtook it.
  public func commitBearerToken(_ token: String) async -> Bool {
    let commit = state.withLock { state in
      state.revision += 1
      let revision = state.revision
      return enqueue(&state) { [self] in
        guard await secrets.set(Self.tokenKey, token),
          (try? await secrets.get(Self.tokenKey)) == token
        else { return false }
        return self.state.withLock { state in
          guard state.revision == revision else { return false }
          state.settled = true
          state.bearerToken = token
          return true
        }
      }
    }
    return await commit.value
  }

  /// Reads the saved token into memory, once; after a failure the next call tries again.
  public func hydrate() async throws {
    let hydration = state.withLock { state in
      if let running = state.hydration { return running }
      let startedAt = state.revision
      let task = Task { [self] in
        do {
          let stored = try await secrets.get(Self.tokenKey)
          self.state.withLock { state in
            // A token written meanwhile is newer.
            if !state.settled, state.revision == startedAt, let stored, !stored.isEmpty {
              state.bearerToken = stored
            }
          }
        } catch {
          self.state.withLock { $0.hydration = nil }
          throw Failure.storeUnavailable
        }
      }
      state.hydration = task
      return task
    }
    try await hydration.value
  }

  @discardableResult
  private func enqueue<Output: Sendable>(
    _ state: inout State, _ work: @escaping @Sendable () async -> Output
  ) -> Task<Output, Never> {
    let previous = state.lastWrite
    let task = Task {
      await previous?.value
      return await work()
    }
    state.lastWrite = Task { _ = await task.value }
    return task
  }
}
