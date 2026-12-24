import Foundation

/// Runs blocking work in call order on one background queue, so neither the
/// caller's thread nor Swift's cooperative pool waits for it.
struct SerialWorker: Sendable {
  private let queue: DispatchQueue

  init(label: String, qos: DispatchQoS = .userInitiated) {
    queue = DispatchQueue(label: label, qos: qos)
  }

  func run<Output: Sendable>(
    _ work: @escaping @Sendable () throws -> Output
  ) async throws -> Output {
    try await withCheckedThrowingContinuation { continuation in
      queue.async { continuation.resume(with: Result(catching: work)) }
    }
  }
}
