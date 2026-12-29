#if canImport(UIKit)
  import UIKit

  /// The keyboard's other end. It has no text of its own: what is typed goes on at once and is kept
  /// nowhere, so the system has nothing to correct, learn or restore.
  final class TerminalKeyInput: UIView, UIKeyInput {
    var onText: (String) -> Void = { _ in }
    var onKey: (TerminalKey, TerminalModifiers) -> Void = { _, _ in }
    /// Already as the program expects it.
    var onInput: (String) -> Void = { _ in }
    var onPaste: () -> Void = {}
    var onFocusChange: (Bool) -> Void = { _ in }

    /// Something secret is being typed. The keyboard then offers nothing and stays off recordings.
    var isSecureTextEntry = false {
      didSet { if isSecureTextEntry != oldValue, isFirstResponder { reloadInputViews() } }
    }
    var allowsInput = false {
      didSet {
        guard allowsInput != oldValue else { return }
        if allowsInput {
          if returns { _ = becomeFirstResponder() }
          returns = false
        } else if isFirstResponder {
          returns = true
          _ = resignFirstResponder()
        }
      }
    }
    /// The keyboard was open when typing stopped being possible. Often that is for a moment only,
    /// as after a look into another app, and then it comes back.
    private var returns = false

    var autocorrectionType = UITextAutocorrectionType.no
    var autocapitalizationType = UITextAutocapitalizationType.none
    var spellCheckingType = UITextSpellCheckingType.no
    var smartQuotesType = UITextSmartQuotesType.no
    var smartDashesType = UITextSmartDashesType.no
    var smartInsertDeleteType = UITextSmartInsertDeleteType.no
    var inlinePredictionType = UITextInlinePredictionType.no
    var keyboardType = UIKeyboardType.default
    var keyboardAppearance = UIKeyboardAppearance.default
    var returnKeyType = UIReturnKeyType.default
    var textContentType: UITextContentType! = UITextContentType(rawValue: "")

    override var isAccessibilityElement: Bool {
      get { allowsInput }
      set {}
    }
    override func accessibilityActivate() -> Bool { becomeFirstResponder() }
    /// Touches are for the screen below it.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }

    override var canBecomeFirstResponder: Bool { allowsInput }

    override func becomeFirstResponder() -> Bool {
      let became = super.becomeFirstResponder()
      if became { onFocusChange(true) }
      return became
    }

    override func resignFirstResponder() -> Bool {
      let resigned = super.resignFirstResponder()
      if resigned { onFocusChange(false) }
      return resigned
    }

    /// Always: the delete key does nothing in a field it takes for empty.
    var hasText: Bool { true }
    func insertText(_ text: String) {
      if text == "\n" { onKey(.enter, []) } else if text == "\t" { onKey(.tab, []) } else { onText(text) }
    }
    func deleteBackward() { onKey(.backspace, []) }

    override func paste(_ sender: Any?) { onPaste() }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      action == #selector(paste(_:)) && UIPasteboard.general.hasStrings
    }

    // MARK: A keyboard of its own

    /// As commands and not as presses: these repeat while they are held.
    private static let repeating: [(input: String, key: TerminalKey)] = [
      (UIKeyCommand.inputUpArrow, .up), (UIKeyCommand.inputDownArrow, .down),
      (UIKeyCommand.inputLeftArrow, .left), (UIKeyCommand.inputRightArrow, .right),
      (UIKeyCommand.inputPageUp, .pageUp), (UIKeyCommand.inputPageDown, .pageDown),
      (UIKeyCommand.inputHome, .home), (UIKeyCommand.inputEnd, .end),
      (UIKeyCommand.inputDelete, .deleteForward),
    ]

    override var keyCommands: [UIKeyCommand]? {
      let modifiers: [UIKeyModifierFlags] = [
        [], .shift, .alternate, .control, [.shift, .alternate], [.shift, .control],
        [.alternate, .control],
      ]
      var commands = Self.repeating.flatMap { entry in
        modifiers.map { UIKeyCommand(input: entry.input, modifierFlags: $0, action: #selector(run)) }
      }
      commands += [
        UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(run)),
        UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(run)),
        UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(run)),
      ]
      for command in commands { command.wantsPriorityOverSystemBehavior = true }
      return commands
    }

    @objc private func run(_ command: UIKeyCommand) {
      let modifiers = TerminalModifiers(command.modifierFlags)
      switch command.input {
      case UIKeyCommand.inputEscape: onKey(.escape, modifiers)
      case "\t": onKey(.tab, modifiers)
      default:
        if let entry = Self.repeating.first(where: { $0.input == command.input }) {
          onKey(entry.key, modifiers)
        }
      }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      let rest = presses.filter { !take($0.key) }
      if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    /// Control with a letter, and the function keys: the text system makes nothing of them.
    private func take(_ key: UIKey?) -> Bool {
      guard let key, !key.modifierFlags.contains(.command) else { return false }
      let codes = UIKeyboardHIDUsage.keyboardF1.rawValue...UIKeyboardHIDUsage.keyboardF12.rawValue
      if codes.contains(key.keyCode.rawValue) {
        onKey(
          .function(key.keyCode.rawValue - codes.lowerBound + 1),
          TerminalModifiers(key.modifierFlags))
        return true
      }
      guard key.modifierFlags.contains(.control), key.charactersIgnoringModifiers.count == 1 else {
        return false
      }
      onInput(
        TerminalEmulator.input(
          key.charactersIgnoringModifiers,
          TerminalModifiers(key.modifierFlags).intersection([.control, .option])))
      return true
    }
  }

  extension TerminalModifiers {
    fileprivate init(_ flags: UIKeyModifierFlags) {
      self = []
      if flags.contains(.shift) { insert(.shift) }
      if flags.contains(.alternate) { insert(.option) }
      if flags.contains(.control) { insert(.control) }
    }
  }
#endif
