// The color tokens. Names and values follow `apps/mobile/global.css`; ColorTokenTests compares
// the two while that file exists. Values stay in CSS notation so they can be checked by eye.

/// Every color of the design system, with its light and dark value.
///
/// Screens use ``RycoPalette`` (`.foregroundStyle(.ryco.foreground)`). The enum is for lists of
/// tokens and for UIKit code, which reads ``platformColor``.
public enum RycoColorToken: String, CaseIterable, Sendable {
  // Page backgrounds
  case screen
  case sheet

  // Popovers and in-app menus: one neutral surface, as the system's own menus.
  case popover

  // Card / surface
  case card
  case cardAlt
  case cardTranslucent

  // Text
  case foreground
  case foregroundSecondary
  case foregroundMuted
  case foregroundTertiary

  // Borders & separators
  case border
  case borderSubtle
  case separator

  // Subtle backgrounds (badges, pills, overlays)
  case subtle
  case subtleStrong
  case inlineSkillBackground
  case inlineSkillBorder
  case inlineSkillForeground

  // Primary action
  case primary
  case primaryForeground
  case primaryShadow

  // Secondary action
  case secondary
  case secondaryForeground
  case secondaryBorder
  case switchActive

  // Danger
  case danger
  case dangerBorder
  case dangerForeground

  // Semantic accents
  case accent
  case accentStrong
  case accentBg
  case accentBorder
  case success
  case successBg
  case successBorder
  case warning
  case accessCaution
  case warningBg
  case warningBorder
  case plan
  case planBg
  case planBorder
  case composerSurface
  case reasoningLow
  case reasoningMedium
  case reasoningHigh
  case reasoningXhigh
  case reasoningMax
  case reasoningUltra
  case reasoningUltracode
  case reasoningThinking
  case reasoningOff
  case fastMode
  case ultrafastMode
  case dialTrack
  case dialNotch
  case dialThumb
  case stop
  case diffAdd
  case diffDel

  // Inputs
  case input
  case inputBorder
  case sidebarSearch
  case placeholder

  // Icons
  case icon
  case iconMuted
  case iconSubtle

  // Header / glass chrome
  case header
  case headerBorder
  case glassSurface
  case glassTint
  case glassSpecular

  // StatusBar
  case statusBar

  // Markdown
  case mdBody
  case mdStrong
  case mdLink
  case mdBlockquoteBorder
  case mdBlockquoteBg
  case mdCodeBg
  case mdCodeText
  case mdUserCodeBg
  case mdUserCodeText
  case mdUserFenceBg
  case mdUserFenceText
  case mdHr

  // Quiet user-message surface
  case userBubble
  case userBubbleForeground
  case userBubbleForegroundMuted

  // Drawer / modal backdrop
  case backdrop
  case drawer
  case drawerShadow

  // QR symbols (TOTP enrolment). Deliberately identical in both schemes: a QR code is read by a camera, not by a person, and inverting it is a scanning failure rather than a theming choice.
  case qrSurface
  case qrModule

  // Misc
  case dotSeparator
  case wordmark
  case chevron

  // Not in global.css: values the old components hold in code
  case merged
  case machineConnected
  case machineConnecting
  case machineNotice
  case machineOffline
  case machineAvatar
  case machineIcon
  case machineMuted
  case machineManage
  case spinner

  /// The token's value in each color scheme, in CSS notation.
  var css: (light: String, dark: String) {
    switch self {
    case .screen: ("#f2f2f7", "#0a0a0a")
    case .sheet: ("rgba(242, 242, 247, 0.98)", "rgba(13, 13, 13, 0.98)")
    case .popover: ("rgba(255, 255, 255, 0.97)", "rgba(44, 44, 44, 0.97)")
    case .card: ("#ffffff", "#141414")
    case .cardAlt: ("#f5f5f5", "#1f1f1f")
    case .cardTranslucent: ("rgba(255, 255, 255, 0.8)", "rgba(20, 20, 20, 0.8)")
    case .foreground: ("#262626", "#ededed")
    case .foregroundSecondary: ("#525252", "#a3a3a3")
    case .foregroundMuted: ("#737373", "#949494")
    case .foregroundTertiary: ("#8e8e93", "#6b6b6b")
    case .border: ("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.1)")
    case .borderSubtle: ("rgba(0, 0, 0, 0.06)", "rgba(255, 255, 255, 0.06)")
    case .separator: ("rgba(0, 0, 0, 0.04)", "rgba(255, 255, 255, 0.05)")
    case .subtle: ("rgba(0, 0, 0, 0.04)", "rgba(255, 255, 255, 0.04)")
    case .subtleStrong: ("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.08)")
    case .inlineSkillBackground: ("rgba(217, 70, 239, 0.12)", "rgba(217, 70, 239, 0.12)")
    case .inlineSkillBorder: ("rgba(217, 70, 239, 0.25)", "rgba(217, 70, 239, 0.25)")
    case .inlineSkillForeground: ("#a21caf", "#f0abfc")
    case .primary: ("#262626", "#ffffff")
    case .primaryForeground: ("#ffffff", "#0a0a0a")
    case .primaryShadow: ("rgba(0, 0, 0, 0.18)", "rgba(0, 0, 0, 0.22)")
    case .secondary: ("#ffffff", "rgba(255, 255, 255, 0.05)")
    case .secondaryForeground: ("#262626", "#ededed")
    case .secondaryBorder: ("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.12)")
    case .switchActive: ("#34c759", "#30d158")
    case .danger: ("#fef2f2", "rgba(224, 69, 95, 0.12)")
    case .dangerBorder: ("rgba(239, 68, 68, 0.12)", "rgba(224, 69, 95, 0.22)")
    case .dangerForeground: ("#dc2626", "#e0455f")
    case .accent: ("#1567a0", "#3b82c4")
    case .accentStrong: ("#12629b", "#4a90cf")
    case .accentBg: ("rgba(21, 103, 160, 0.1)", "rgba(59, 130, 196, 0.14)")
    case .accentBorder: ("rgba(21, 103, 160, 0.18)", "rgba(59, 130, 196, 0.22)")
    case .success: ("#00764a", "#2fa37a")
    case .successBg: ("#b7d6cb", "rgba(47, 163, 122, 0.14)")
    case .successBorder: ("rgba(0, 118, 74, 0.18)", "rgba(47, 163, 122, 0.22)")
    case .warning: ("#9a6b12", "#c99a3a")
    case .accessCaution: ("#ca3500", "#ff8904")
    case .warningBg: ("rgba(201, 154, 58, 0.14)", "rgba(201, 154, 58, 0.14)")
    case .warningBorder: ("rgba(201, 154, 58, 0.22)", "rgba(201, 154, 58, 0.22)")
    case .plan: ("#7651a6", "#b79ad8")
    case .planBg: ("rgba(118, 81, 166, 0.1)", "rgba(151, 111, 194, 0.14)")
    case .planBorder: ("rgba(118, 81, 166, 0.2)", "rgba(183, 154, 216, 0.22)")
    case .composerSurface: ("#e9e9ee", "#191919")
    case .reasoningLow: ("#62748e", "#90a1b9")
    case .reasoningMedium: ("#155dfc", "#51a2ff")
    case .reasoningHigh: ("#4f39f6", "#7c86ff")
    case .reasoningXhigh: ("#7f22fe", "#a684ff")
    case .reasoningMax: ("#c800de", "#ed6bff")
    case .reasoningUltra: ("#e60076", "#fb64b6")
    case .reasoningUltracode: ("#6d5ce8", "#b3a8ff")
    case .reasoningThinking: ("#0084d1", "#00bcff")
    case .reasoningOff: ("#71717b", "#9f9fa9")
    case .fastMode: ("#e17100", "#fdc700")
    case .ultrafastMode: ("#f54900", "#ff8904")
    case .dialTrack: ("rgba(0, 0, 0, 0.06)", "rgba(255, 255, 255, 0.065)")
    case .dialNotch: ("rgba(0, 0, 0, 0.22)", "rgba(255, 255, 255, 0.3)")
    case .dialThumb: ("#ffffff", "#f4f4f5")
    case .stop: ("rgba(255, 32, 86, 0.9)", "rgba(255, 32, 86, 0.9)")
    case .diffAdd: ("#00764a", "#2fa37a")
    case .diffDel: ("#c7113f", "#e0455f")
    case .input: ("#ffffff", "#141414")
    case .inputBorder: ("rgba(0, 0, 0, 0.1)", "rgba(255, 255, 255, 0.08)")
    case .sidebarSearch: ("rgba(118, 118, 128, 0.12)", "rgba(118, 118, 128, 0.24)")
    case .placeholder: ("#a3a3a3", "#5a5a5a")
    case .icon: ("#262626", "#f5f5f5")
    case .iconMuted: ("#525252", "#a3a3a3")
    case .iconSubtle: ("#a3a3a3", "#8e8e93")
    case .header: ("rgba(255, 255, 255, 0.97)", "rgba(10, 10, 10, 0.8)")
    case .headerBorder: ("rgba(0, 0, 0, 0.06)", "rgba(255, 255, 255, 0.08)")
    case .glassSurface: ("rgba(255, 255, 255, 0.72)", "rgba(18, 18, 18, 0.64)")
    case .glassTint: ("rgba(255, 255, 255, 0.18)", "rgba(255, 255, 255, 0.05)")
    case .glassSpecular: ("rgba(255, 255, 255, 0.7)", "rgba(255, 255, 255, 0.12)")
    case .statusBar: ("#f2f2f7", "#0a0a0a")
    case .mdBody: ("#111111", "#e5e5e5")
    case .mdStrong: ("#000000", "#f5f5f5")
    case .mdLink: ("#2563eb", "#60a5fa")
    case .mdBlockquoteBorder: ("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.1)")
    case .mdBlockquoteBg: ("rgba(0, 0, 0, 0.02)", "rgba(255, 255, 255, 0.03)")
    case .mdCodeBg: ("rgba(0, 0, 0, 0.04)", "rgba(255, 255, 255, 0.06)")
    case .mdCodeText: ("#262626", "#e5e5e5")
    case .mdUserCodeBg: ("rgba(255, 255, 255, 0.22)", "rgba(255, 255, 255, 0.18)")
    case .mdUserCodeText: ("#ffffff", "#ffffff")
    case .mdUserFenceBg: ("rgba(0, 0, 0, 0.16)", "rgba(0, 0, 0, 0.28)")
    case .mdUserFenceText: ("#ffffff", "#ffffff")
    case .mdHr: ("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.08)")
    case .userBubble: ("#e4e4e7", "#27272a")
    case .userBubbleForeground: ("#27272a", "#f4f4f5")
    case .userBubbleForegroundMuted: ("#52525b", "#a1a1aa")
    case .backdrop: ("rgba(0, 0, 0, 0.22)", "rgba(0, 0, 0, 0.55)")
    case .drawer: ("rgba(255, 255, 255, 0.99)", "rgba(14, 14, 14, 0.99)")
    case .drawerShadow: ("rgba(0, 0, 0, 0.12)", "rgba(0, 0, 0, 0.32)")
    case .qrSurface: ("#ffffff", "#ffffff")
    case .qrModule: ("#000000", "#000000")
    case .dotSeparator: ("rgba(0, 0, 0, 0.2)", "rgba(255, 255, 255, 0.2)")
    case .wordmark: ("#262626", "#f5f5f5")
    case .chevron: ("rgba(0, 0, 0, 0.2)", "rgba(255, 255, 255, 0.2)")
    case .merged: ("#8e51ff", "#8e51ff")
    case .machineConnected: ("#34c759", "#34c759")
    case .machineConnecting: ("#ffb43c", "#ffb43c")
    case .machineNotice: ("#b26b00", "#ffb43c")
    case .machineOffline: ("#6e6e78", "#6e6e78")
    case .machineAvatar: ("rgba(0,0,0,0.06)", "rgba(255,255,255,0.08)")
    case .machineIcon: ("#262626", "#f2f2f4")
    case .machineMuted: ("#8e8e93", "#8e8e98")
    case .machineManage: ("#1567a0", "#8ab4ff")
    case .spinner: ("#999999", "#999999")
    }
  }

  /// The custom property this token replaces (`--color-card-alt`), or nil for a value that the
  /// old app kept in a component.
  public var cssName: String? {
    switch self {
    case .merged,
      .machineConnected,
      .machineConnecting,
      .machineNotice,
      .machineOffline,
      .machineAvatar,
      .machineIcon,
      .machineMuted,
      .machineManage,
      .spinner:
      nil
    default:
      "--color-" + rawValue.reduce(into: "") { name, character in
        name += character.isUppercase ? "-" + character.lowercased() : String(character)
      }
    }
  }
}
