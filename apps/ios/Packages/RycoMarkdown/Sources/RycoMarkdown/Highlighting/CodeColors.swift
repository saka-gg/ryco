/// A stretch of one line in one color, for code this package does not lay out itself, such as a
/// diff.
public struct RycoCodeRun: Hashable, Sendable {
  /// Where it ends, in UTF-8 bytes from the start of the line.
  public let end: Int
  /// `0xRRGGBBAA`
  public let light: UInt32
  public let dark: UInt32
}

public enum RycoCodeColors {
  /// The colors of every line, on a worker; plain lines, and every line of a language without a
  /// grammar, have no runs. Nil once the task is cancelled.
  public static func runs(of lines: [String], language: String) async -> [[RycoCodeRun]]? {
    let work = Task.detached(priority: .userInitiated) { () -> [[RycoCodeRun]]? in
      let code = Array(lines.joined(separator: "\n").utf8)
      let session = Highlighter.Session(language: language)
      while !session.update(code, until: .now + .milliseconds(30)) {
        if Task.isCancelled { return nil }
        await Task.yield()
      }
      return session.lines.map { line in
        line.map { RycoCodeRun(end: $0.end, light: $0.style.light, dark: $0.style.dark) }
      }
    }
    return await withTaskCancellationHandler {
      await work.value
    } onCancel: {
      work.cancel()
    }
  }
}
