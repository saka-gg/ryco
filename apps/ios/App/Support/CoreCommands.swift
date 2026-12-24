import Observation
import RycoRuntime

extension RycoCore {
  /// Runs a command nobody waits for, such as a choice whose effect comes back with the topic.
  /// It cannot fail for a reason worth telling: its contract names none.
  func send<Command: BridgeCommand>(_ command: Command) where Command.Failure == NoFailure {
    Task { try? await run(command) }
  }
}

/// The commands a screen's buttons run, one at a time, and what went wrong with the last one.
@MainActor @Observable final class CommandRunner {
  private(set) var isBusy = false
  private(set) var error: String?

  /// Nothing while another one runs.
  func run<Command: BridgeCommand>(
    _ command: Command, on core: RycoCore, then done: @escaping @MainActor () -> Void = {}
  ) {
    guard !isBusy else { return }
    isBusy = true
    error = nil
    Task {
      defer { isBusy = false }
      do throws(CommandError<Command.Failure>) {
        _ = try await core.run(command)
        done()
      } catch {
        self.error = error.message
      }
    }
  }
}
