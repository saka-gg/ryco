import RycoRuntime

extension RycoCore {
  /// Runs a command nobody waits for, such as a choice whose effect comes back with the topic.
  /// It cannot fail for a reason worth telling: its contract names none.
  func send<Command: BridgeCommand>(_ command: Command) where Command.Failure == NoFailure {
    Task { try? await run(command) }
  }
}
