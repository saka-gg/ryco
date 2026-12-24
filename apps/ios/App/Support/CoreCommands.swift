import RycoRuntime

// Every command that can fail goes through `attempt` or `send`, or answers for its error on screen
// itself. A `try?` around one needs a comment that says why nobody has to know.
extension RycoCore {
  /// Runs a command and says in `CoreNotices` when it did not work; nil then.
  ///
  /// - Parameter isShown: a failure the command's contract names is on screen already, in a topic.
  ///   A core that is not there, or a bug, never is.
  @discardableResult
  func attempt<Command: BridgeCommand>(
    _ command: Command, orSay title: String = "That did not work",
    failureIsShown isShown: Bool = false
  ) async -> Command.Result? {
    do throws(CommandError<Command.Failure>) {
      return try await run(command)
    } catch {
      switch error {
      case .cancelled: break
      case .failed where isShown: break
      case .failed, .notRunning, .unexpected:
        CoreNotices.shared.say(title, detail: error.message)
      }
      return nil
    }
  }

  /// The same for a command nobody waits for, such as a choice whose effect comes with a topic.
  func send<Command: BridgeCommand>(
    _ command: Command, orSay title: String = "That did not work", failureIsShown: Bool = false
  ) {
    Task { await attempt(command, orSay: title, failureIsShown: failureIsShown) }
  }
}
