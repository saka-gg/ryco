import Observation
import RycoRuntime
import RycoTerminal
import SwiftUI

/// A chat's terminal on screen: the core says what is shown and what may be done, this turns its
/// output into a picture and what a person does into the bytes a program expects.
///
/// What is typed goes to the core and nowhere else; nothing here keeps it.
@MainActor @Observable final class TerminalModel {
  struct Paste: Equatable {
    var text: String
    var question: TerminalQuestion
  }

  private enum Outgoing {
    case typed(terminalId: String, data: String)
    case pasted(TerminalPasteCommand)
  }

  let store: TopicStore<TerminalScreenTopic>
  @ObservationIgnored let screen: TerminalScreenView

  /// The output's end is in sight.
  private(set) var isFollowing = true
  private(set) var isKeyboardShown = false
  /// There is a screen to show, of this terminal and not the one before.
  private(set) var hasPicture = false
  /// Held for the next key.
  private(set) var held: TerminalModifiers = []
  var paste: Paste?

  @ObservationIgnored private let core: RycoCore
  @ObservationIgnored private let player = TerminalPlayer()
  @ObservationIgnored private var session: String?
  @ObservationIgnored private var lastNumber = 0
  @ObservationIgnored private var grid: (columns: Int, rows: Int)?
  /// What goes to the machine, one after the other, so nothing overtakes anything.
  @ObservationIgnored private var outgoing: [Outgoing] = []
  @ObservationIgnored private var isSending = false

  init(core: RycoCore, route: TerminalScreen) {
    self.core = core
    if let terminalId = route.terminalId {
      core.send(
        TerminalShowCommand(
          environmentId: route.environmentId, threadId: route.threadId, terminalId: terminalId))
    }
    store = core.subscribe(
      to: TerminalScreenTopic(environmentId: route.environmentId, threadId: route.threadId))
    screen = TerminalScreenView(fontSize: 10, texts: .init(nil))
    connect()
    follow()
  }

  private var state: TerminalScreenTopic.State? { store.state }

  private func connect() {
    player.onPicture = { [weak self] picture in
      guard let self else { return }
      screen.show(picture)
      if hasPicture != (picture != nil) { hasPicture = picture != nil }
    }
    player.onProgress = { [weak self] number in
      guard let self, let session else { return }
      core.send(TerminalProgressCommand(session: session, number: Double(number)))
    }
    player.onReply = { [weak self] in self?.send($1, to: $0) }
    screen.onGrid = { [weak self] columns, rows in
      guard let self else { return }
      grid = (columns, rows)
      player.resize(columns: columns, rows: rows)
      sendGrid()
    }
    screen.onText = { [weak self] in self?.type($0) }
    screen.onKey = { [weak self] in self?.press($0, $1) }
    screen.onInput = { [weak self] in self?.send($0) }
    screen.onPaste = { [weak self] in
      if let text = UIPasteboard.general.string { self?.paste(text) }
    }
    screen.onCopy = { [weak self] in self?.copy($0) }
    screen.onFollowChange = { [weak self] in self?.isFollowing = $0 }
    screen.onKeyboardChange = { [weak self] isShown in
      guard let self else { return }
      isKeyboardShown = isShown
      if !isShown { held = [] }
      send(screen.focusInput(isShown))
    }
    screen.onFontSize = { [weak self] in
      self?.core.send(TerminalSetFontSizeCommand(size: Double($0)))
    }
  }

  // MARK: Following the core

  private func follow() {
    withObservationTracking {
      apply(state, store.lists.output.rows.map(\.value))
    } onChange: { [weak self] in
      Task { @MainActor in self?.follow() }
    }
  }

  private func apply(_ state: TerminalScreenTopic.State?, _ output: [TerminalOutput]) {
    guard let state else { return }
    screen.fontSizes = state.minFontSize...max(state.minFontSize, state.maxFontSize)
    screen.fontSize = state.fontSize
    screen.texts = .init(state.labels)
    // It lies over the letters, which have to show through it.
    screen.selectionColor = UIColor(terminalHex: state.colors.cursor)?.withAlphaComponent(0.3) ?? screen.selectionColor
    screen.allowsInput = state.writable
    screen.isSecret = state.secretInput
    if session != state.session {
      session = state.session
      lastNumber = 0
      outgoing = []
      player.reset(palette: TerminalPalette(state.colors))
      sendGrid()
    }
    if player.shown != state.terminalId {
      paste = nil
      held = []
      screen.followEnd()
      player.show(state.terminalId)
    }
    let steps = output.compactMap { row -> TerminalStep? in
      let number = Int(row.number)
      guard number > lastNumber else { return nil }
      let kind: TerminalStep.Kind =
        switch row.kind {
        case .replace: .replace(row.data)
        case .write: .write(row.data)
        case .clear: .clear
        case .forget: .forget
        }
      return TerminalStep(number: number, terminal: row.terminalId, kind: kind)
    }
    guard let last = steps.last else { return }
    lastNumber = last.number
    player.add(steps)
  }

  private func sendGrid() {
    guard let session, let grid else { return }
    core.send(
      TerminalResizeCommand(
        session: session, columns: Double(grid.columns), rows: Double(grid.rows)))
  }

  // MARK: Input

  private func type(_ text: String) {
    send(TerminalEmulator.input(text, held))
    held = []
  }

  func press(_ key: TerminalKey, _ modifiers: TerminalModifiers = []) {
    send(screen.input(key, modifiers.union(held)))
    held = []
  }

  func press(_ key: TerminalBarKeyKind) {
    screen.followEnd()
    switch key {
    case .control: held.formSymmetricDifference(.control)
    case .option: held.formSymmetricDifference(.option)
    case .escape: press(.escape, [])
    case .tab: press(.tab, [])
    case .up: press(.up, [])
    case .down: press(.down, [])
    case .left: press(.left, [])
    case .right: press(.right, [])
    case .home: press(.home, [])
    case .end: press(.end, [])
    case .pageUp: press(.pageUp, [])
    case .pageDown: press(.pageDown, [])
    case .pipe: type("|")
    case .slash: type("/")
    case .hyphen: type("-")
    case .tilde: type("~")
    case .interrupt: chord("c")
    case .search: chord("r")
    case .endOfInput: chord("d")
    case .suspend: chord("z")
    case .clearScreen: chord("l")
    }
  }

  private func chord(_ letter: String) {
    send(TerminalEmulator.input(letter, .control))
    held = []
  }

  private func send(_ data: String) {
    if let terminalId = state?.terminalId { send(data, to: terminalId) }
  }

  private func send(_ data: String, to terminalId: String) {
    guard !data.isEmpty else { return }
    // What comes while an earlier command is on its way goes together.
    if case .typed(terminalId, let waiting) = outgoing.last {
      outgoing[outgoing.count - 1] = .typed(terminalId: terminalId, data: waiting + data)
    } else {
      outgoing.append(.typed(terminalId: terminalId, data: data))
    }
    sendNext()
  }

  private func sendNext() {
    guard !isSending else { return }
    isSending = true
    Task {
      while let session, !outgoing.isEmpty {
        switch outgoing.removeFirst() {
        case .typed(let terminalId, let data):
          await core.attempt(
            TerminalTypeCommand(session: session, terminalId: terminalId, data: data))
        case .pasted(let command):
          guard let question = await core.attempt(command)?.question else { continue }
          if state?.terminalId == command.terminalId {
            paste = Paste(text: command.text, question: question)
          }
        }
      }
      isSending = false
    }
  }

  // MARK: The clipboard

  func paste(_ text: String, isConfirmed: Bool = false) {
    guard let session, let terminalId = state?.terminalId, !text.isEmpty else { return }
    screen.followEnd()
    outgoing.append(
      .pasted(
        TerminalPasteCommand(
          session: session, terminalId: terminalId, text: text, bracketed: screen.takesPasteAsOne,
          confirmed: isConfirmed)))
    sendNext()
  }

  func copyAll() {
    let text = screen.wholeText
    if !text.isEmpty { copy(text) }
  }

  private func copy(_ text: String) {
    UIPasteboard.general.string = text
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    if let copied = state?.labels.copied {
      AccessibilityNotification.Announcement(copied).post()
    }
  }

  // MARK: The terminal itself

  func show(_ terminalId: String) {
    core.send(
      TerminalShowCommand(
        environmentId: store.topic.environmentId, threadId: store.topic.threadId,
        terminalId: terminalId))
  }

  func close(_ terminalId: String, deletingOutput: Bool) {
    run { TerminalCloseCommand(session: $0, terminalId: terminalId, deleteOutput: deletingOutput) }
  }

  func run<Command: BridgeCommand>(_ command: (_ session: String) -> Command) {
    if let session { core.send(command(session)) }
  }

  func setFontSize(_ size: Double?) { core.send(TerminalSetFontSizeCommand(size: size)) }
}

extension TerminalScreenView.Texts {
  fileprivate init(_ labels: TerminalLabels?) {
    self.init(
      output: labels?.output ?? "", noOutput: labels?.noOutput ?? "", copy: labels?.copy ?? "",
      selectAll: labels?.selectAll ?? "", input: labels?.input ?? "",
      secretInput: labels?.secretInput ?? "")
  }
}

extension TerminalPalette {
  init(_ colors: TerminalColors) {
    let white = TerminalRGB(255, 255, 255)
    func color(_ hex: String, _ other: TerminalRGB) -> TerminalRGB {
      TerminalRGB(hex: hex) ?? other
    }
    let ansi = colors.ansi.prefix(16).map { color($0, white) }
    self.init(
      foreground: color(colors.foreground, white), background: color(colors.background, .init(0, 0, 0)),
      cursor: color(colors.cursor, white),
      ansi: ansi + Array(repeating: white, count: 16 - ansi.count))
  }
}

extension Color {
  /// The terminal's colors are the same in both appearances, as programs expect them.
  init(terminalHex hex: String) {
    self = UIColor(terminalHex: hex).map(Color.init(uiColor:)) ?? .black
  }
}

extension UIColor {
  /// `#rrggbb`.
  fileprivate convenience init?(terminalHex hex: String) {
    guard let color = TerminalRGB(hex: hex) else { return nil }
    self.init(
      red: CGFloat(color.red) / 255, green: CGFloat(color.green) / 255,
      blue: CGFloat(color.blue) / 255, alpha: 1)
  }
}
