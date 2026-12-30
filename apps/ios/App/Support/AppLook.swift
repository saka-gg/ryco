import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

#if DEBUG
  import notify
#endif

/// The theme and the text sizes. The core keeps the choice; a copy from the last run lets the app
/// open with it, before the core has said anything.
@MainActor @Observable final class AppLook {
  struct Choice: Codable, Equatable {
    var theme = SettingsTheme.system
    var baseFontSize: Double?
    var codeFontSize: Double?
    var terminalFontSize: Double?
    /// Optional: a copy an older version saved does not have it.
    var wrapsCode: Bool?

    var typography: RycoTypography {
      RycoTypography(
        baseSize: baseFontSize.map { CGFloat($0) } ?? RycoTypography.defaultBaseSize,
        codeSize: codeFontSize.map { CGFloat($0) },
        terminalSize: terminalFontSize.map { CGFloat($0) })
    }
  }

  private static let key = "ryco.look"

  private(set) var choice: Choice
  fileprivate let store: TopicStore<SettingsLookTopic>

  init(core: RycoCore) {
    let saved = UserDefaults.standard.data(forKey: Self.key)
    choice = saved.flatMap { try? JSONDecoder().decode(Choice.self, from: $0) } ?? Choice()
    store = core.subscribe(to: SettingsLookTopic())
  }

  static func forget() { UserDefaults.standard.removeObject(forKey: key) }

  fileprivate func follow() {
    guard let state = store.state, state.isKnown else { return }
    let next = Choice(
      theme: state.theme, baseFontSize: state.baseFontSize, codeFontSize: state.codeFontSize,
      terminalFontSize: state.terminalFontSize, wrapsCode: state.wrapsCode)
    guard next != choice else { return }
    choice = next
    // Without the copy the next start shows the default look for a moment.
    if let data = try? JSONEncoder().encode(next) {
      UserDefaults.standard.set(data, forKey: Self.key)
    }
  }
}

extension View {
  /// Ryco's fonts and colors as the person chose them, for the root of the window.
  func appLook(_ look: AppLook) -> some View { modifier(AppLookModifier(look: look)) }
}

private struct AppLookModifier: ViewModifier {
  let look: AppLook

  func body(content: Content) -> some View {
    content
      .rycoRoot(typography: look.choice.typography)
      .markdownWrapsCode(look.choice.wrapsCode ?? false)
      .background { WindowTheme(theme: look.choice.theme) }
      .onChange(of: look.store.state, initial: true) { look.follow() }
  }
}

/// Sets the theme on the window, which covers sheets, alerts and menus as well.
/// `preferredColorScheme` does not give a sheet back to the system's setting.
private struct WindowTheme: UIViewRepresentable {
  let theme: SettingsTheme

  func makeUIView(context: Context) -> Marker { Marker() }

  func updateUIView(_ view: Marker, context: Context) {
    view.style =
      switch theme {
      case .system: .unspecified
      case .light: .light
      case .dark: .dark
      }
  }

  final class Marker: UIView {
    var style = UIUserInterfaceStyle.unspecified { didSet { apply() } }

    #if DEBUG
      /// What a UI test's runner asks for (`notifyutil -p dev.ryco.look.dark`): with a test
      /// attached, the simulator's own change does not always reach the app.
      private static var asked: UIUserInterfaceStyle?

      override init(frame: CGRect) {
        super.init(frame: frame)
        for (name, style) in [("dark", UIUserInterfaceStyle.dark), ("light", .light)] {
          var token: Int32 = 0
          notify_register_dispatch("dev.ryco.look.\(name)", &token, .main) { [weak self] _ in
            Self.asked = style
            self?.apply()
          }
        }
      }

      @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    #endif

    override func didMoveToWindow() {
      super.didMoveToWindow()
      apply()
    }

    private func apply() {
      #if DEBUG
        let style = style == .unspecified ? Self.asked ?? style : style
      #endif
      if window?.overrideUserInterfaceStyle != style { window?.overrideUserInterfaceStyle = style }
    }
  }
}
