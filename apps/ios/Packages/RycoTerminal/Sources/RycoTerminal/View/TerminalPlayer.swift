import Synchronization

/// One piece of a terminal's output, in the order the machine sent it.
public struct TerminalStep: Sendable {
  public enum Kind: Sendable {
    /// Starts over with this scrollback. What it asks for was answered long ago.
    case replace(String)
    case write(String)
    case clear
    /// The terminal is gone.
    case forget
  }

  public let number: Int
  public let terminal: String
  public let kind: Kind

  public init(number: Int, terminal: String, kind: Kind) {
    self.number = number
    self.terminal = terminal
    self.kind = kind
  }
}

/// Reads output away from the main thread, in order, and hands back pictures of the screen.
///
/// While one piece is read the next ones wait, and `onProgress` says what was read, so whoever
/// sends them never gets far ahead of what a person sees.
@MainActor public final class TerminalPlayer {
  /// The shown terminal's newest screen; nil while there is none.
  public var onPicture: (TerminalEmulator?) -> Void = { _ in }
  /// Every step up to this number was read.
  public var onProgress: (Int) -> Void = { _ in }
  /// What a program asked its terminal, answered.
  public var onReply: (_ terminal: String, _ reply: String) -> Void = { _, _ in }

  public private(set) var shown: String?

  private var worker: TerminalWorker?
  private var palette: TerminalPalette?
  private var size: (columns: Int, rows: Int)?
  private var waiting: [TerminalStep] = []
  private var needsPicture = false
  private var isReading = false
  /// Counts the starts: what an earlier worker still answers is dropped.
  private var run = 0
  private var held: TerminalEmulator?
  private var release: Task<Void, Never>?

  /// How long a program may keep half a frame from the screen, as xterm.js lets it.
  private static let longestHold = Duration.seconds(1)

  public init() {}

  /// Forgets every terminal. The next steps start new ones, once a size is known.
  public func reset(palette: TerminalPalette) {
    run += 1
    self.palette = palette
    worker = nil
    waiting = []
    isReading = false
    dropHeld()
    if let size { start(size) }
  }

  public func resize(columns: Int, rows: Int) {
    let size = (columns, rows)
    if let old = self.size, old == size { return }
    self.size = size
    guard let worker else { return start(size) }
    needsPicture = true
    Task { [run] in
      await worker.resize(columns: columns, rows: rows)
      if run == self.run { read() }
    }
  }

  public func show(_ terminal: String?) {
    guard shown != terminal else { return }
    shown = terminal
    dropHeld()
    needsPicture = true
    read()
  }

  public func add(_ steps: [TerminalStep]) {
    guard !steps.isEmpty else { return }
    waiting += steps
    read()
  }

  private func start(_ size: (columns: Int, rows: Int)) {
    guard let palette else { return }
    worker = TerminalWorker(columns: size.columns, rows: size.rows, palette: palette)
    needsPicture = true
    read()
  }

  private func read() {
    guard !isReading, let worker, !waiting.isEmpty || needsPicture else { return }
    isReading = true
    needsPicture = false
    let steps = waiting
    waiting = []
    Task { [run, shown] in
      let result = await worker.read(steps, showing: shown)
      guard run == self.run else { return }
      isReading = false
      for (terminal, reply) in result.replies { onReply(terminal, reply) }
      if shown == self.shown { present(result.picture) }
      if let last = steps.last { onProgress(last.number) }
      read()
    }
  }

  /// A frame a program has only begun waits for its end.
  private func present(_ picture: TerminalEmulator?) {
    guard let picture, picture.modes.isHoldingFrame else {
      dropHeld()
      return onPicture(picture)
    }
    held = picture
    guard release == nil else { return }
    release = Task { [weak self] in
      try? await Task.sleep(for: Self.longestHold)
      guard !Task.isCancelled, let self, let held else { return }
      dropHeld()
      onPicture(held)
    }
  }

  private func dropHeld() {
    held = nil
    release?.cancel()
    release = nil
  }
}

private actor TerminalWorker {
  struct Result: Sendable {
    var picture: TerminalEmulator?
    var replies: [(terminal: String, reply: String)] = []
  }

  private var terminals: [String: TerminalEmulator] = [:]
  private static let identities = Mutex(0)
  private var columns: Int
  private var rows: Int
  private let palette: TerminalPalette

  init(columns: Int, rows: Int, palette: TerminalPalette) {
    self.columns = columns
    self.rows = rows
    self.palette = palette
  }

  func resize(columns: Int, rows: Int) {
    self.columns = columns
    self.rows = rows
    for terminal in terminals.keys { terminals[terminal]?.resize(columns: columns, rows: rows) }
  }

  func read(_ steps: [TerminalStep], showing shown: String?) -> Result {
    var result = Result()
    for step in steps {
      switch step.kind {
      case .forget: terminals[step.terminal] = nil
      case .clear:
        terminals[step.terminal] = blank()
      case .replace(let scrollback):
        var terminal = blank()
        terminal.write(scrollback)
        _ = terminal.takeReplies()
        terminals[step.terminal] = terminal
      case .write(let output):
        if terminals[step.terminal] == nil { terminals[step.terminal] = blank() }
        terminals[step.terminal]?.write(output)
        if let reply = terminals[step.terminal]?.takeReplies(), !reply.isEmpty {
          result.replies.append((step.terminal, reply))
        }
      }
    }
    result.picture = shown.flatMap { terminals[$0] }
    return result
  }

  private func blank() -> TerminalEmulator {
    var terminal = TerminalEmulator(columns: columns, rows: rows, palette: palette)
    terminal.identity = Self.identities.withLock {
      $0 += 1
      return $0
    }
    return terminal
  }
}
