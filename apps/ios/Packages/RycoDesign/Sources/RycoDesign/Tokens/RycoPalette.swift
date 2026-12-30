import SwiftUI

/// The colors as SwiftUI reads them: `.foregroundStyle(.ryco.foregroundMuted)`,
/// `Color.ryco.card`. Each one follows the color scheme of the view that draws it.
public struct RycoPalette: Sendable {
  static let shared = RycoPalette()

  public let screen = RycoColorToken.screen.color
  /// The same as `#rrggbb`, for a web page that has to look like a part of the screen.
  public static let screenHex: (light: String, dark: String) = RycoColorToken.screen.css
  public let sheet = RycoColorToken.sheet.color
  public let popover = RycoColorToken.popover.color
  public let card = RycoColorToken.card.color
  public let cardAlt = RycoColorToken.cardAlt.color
  public let cardTranslucent = RycoColorToken.cardTranslucent.color
  public let foreground = RycoColorToken.foreground.color
  public let foregroundSecondary = RycoColorToken.foregroundSecondary.color
  public let foregroundMuted = RycoColorToken.foregroundMuted.color
  public let foregroundTertiary = RycoColorToken.foregroundTertiary.color
  public let border = RycoColorToken.border.color
  public let borderSubtle = RycoColorToken.borderSubtle.color
  public let separator = RycoColorToken.separator.color
  public let subtle = RycoColorToken.subtle.color
  public let subtleStrong = RycoColorToken.subtleStrong.color
  public let inlineSkillBackground = RycoColorToken.inlineSkillBackground.color
  public let inlineSkillBorder = RycoColorToken.inlineSkillBorder.color
  public let inlineSkillForeground = RycoColorToken.inlineSkillForeground.color
  public let primary = RycoColorToken.primary.color
  public let primaryForeground = RycoColorToken.primaryForeground.color
  public let primaryShadow = RycoColorToken.primaryShadow.color
  public let secondary = RycoColorToken.secondary.color
  public let secondaryForeground = RycoColorToken.secondaryForeground.color
  public let secondaryBorder = RycoColorToken.secondaryBorder.color
  public let switchActive = RycoColorToken.switchActive.color
  public let danger = RycoColorToken.danger.color
  public let dangerBorder = RycoColorToken.dangerBorder.color
  public let dangerForeground = RycoColorToken.dangerForeground.color
  public let accent = RycoColorToken.accent.color
  public let accentStrong = RycoColorToken.accentStrong.color
  public let accentBg = RycoColorToken.accentBg.color
  public let accentBorder = RycoColorToken.accentBorder.color
  public let success = RycoColorToken.success.color
  public let successBg = RycoColorToken.successBg.color
  public let successBorder = RycoColorToken.successBorder.color
  public let warning = RycoColorToken.warning.color
  public let accessCaution = RycoColorToken.accessCaution.color
  public let warningBg = RycoColorToken.warningBg.color
  public let warningBorder = RycoColorToken.warningBorder.color
  public let plan = RycoColorToken.plan.color
  public let planBg = RycoColorToken.planBg.color
  public let planBorder = RycoColorToken.planBorder.color
  public let composerSurface = RycoColorToken.composerSurface.color
  public let reasoningLow = RycoColorToken.reasoningLow.color
  public let reasoningMedium = RycoColorToken.reasoningMedium.color
  public let reasoningHigh = RycoColorToken.reasoningHigh.color
  public let reasoningXhigh = RycoColorToken.reasoningXhigh.color
  public let reasoningMax = RycoColorToken.reasoningMax.color
  public let reasoningUltra = RycoColorToken.reasoningUltra.color
  public let reasoningUltracode = RycoColorToken.reasoningUltracode.color
  public let reasoningThinking = RycoColorToken.reasoningThinking.color
  public let reasoningOff = RycoColorToken.reasoningOff.color
  public let fastMode = RycoColorToken.fastMode.color
  public let ultrafastMode = RycoColorToken.ultrafastMode.color
  public let dialTrack = RycoColorToken.dialTrack.color
  public let dialNotch = RycoColorToken.dialNotch.color
  public let dialThumb = RycoColorToken.dialThumb.color
  public let stop = RycoColorToken.stop.color
  public let diffAdd = RycoColorToken.diffAdd.color
  public let diffDel = RycoColorToken.diffDel.color
  public let input = RycoColorToken.input.color
  public let inputBorder = RycoColorToken.inputBorder.color
  public let sidebarSearch = RycoColorToken.sidebarSearch.color
  public let placeholder = RycoColorToken.placeholder.color
  public let icon = RycoColorToken.icon.color
  public let iconMuted = RycoColorToken.iconMuted.color
  public let iconSubtle = RycoColorToken.iconSubtle.color
  public let header = RycoColorToken.header.color
  public let headerBorder = RycoColorToken.headerBorder.color
  public let glassSurface = RycoColorToken.glassSurface.color
  public let glassTint = RycoColorToken.glassTint.color
  public let glassSpecular = RycoColorToken.glassSpecular.color
  public let statusBar = RycoColorToken.statusBar.color
  public let mdBody = RycoColorToken.mdBody.color
  public let mdStrong = RycoColorToken.mdStrong.color
  public let mdLink = RycoColorToken.mdLink.color
  public let mdBlockquoteBorder = RycoColorToken.mdBlockquoteBorder.color
  public let mdBlockquoteBg = RycoColorToken.mdBlockquoteBg.color
  public let mdCodeBg = RycoColorToken.mdCodeBg.color
  public let mdCodeText = RycoColorToken.mdCodeText.color
  public let mdUserCodeBg = RycoColorToken.mdUserCodeBg.color
  public let mdUserCodeText = RycoColorToken.mdUserCodeText.color
  public let mdUserFenceBg = RycoColorToken.mdUserFenceBg.color
  public let mdUserFenceText = RycoColorToken.mdUserFenceText.color
  public let mdHr = RycoColorToken.mdHr.color
  public let userBubble = RycoColorToken.userBubble.color
  public let userBubbleForeground = RycoColorToken.userBubbleForeground.color
  public let userBubbleForegroundMuted = RycoColorToken.userBubbleForegroundMuted.color
  public let backdrop = RycoColorToken.backdrop.color
  public let drawer = RycoColorToken.drawer.color
  public let drawerShadow = RycoColorToken.drawerShadow.color
  public let qrSurface = RycoColorToken.qrSurface.color
  public let qrModule = RycoColorToken.qrModule.color
  public let dotSeparator = RycoColorToken.dotSeparator.color
  public let wordmark = RycoColorToken.wordmark.color
  public let chevron = RycoColorToken.chevron.color

  /// Merged change requests (Tailwind violet-500).
  public let merged = RycoColorToken.merged.color
  /// A connected machine's dot and status word.
  public let machineConnected = RycoColorToken.machineConnected.color
  /// A connecting machine's dot and status word.
  public let machineConnecting = RycoColorToken.machineConnecting.color
  /// A machine's status word and notices that need attention, in a list or on its page.
  public let machineNotice = RycoColorToken.machineNotice.color
  /// An offline machine's dot and status word.
  public let machineOffline = RycoColorToken.machineOffline.color
  /// The disc behind a machine's symbol.
  public let machineAvatar = RycoColorToken.machineAvatar.color
  /// A machine's symbol.
  public let machineIcon = RycoColorToken.machineIcon.color
  /// The way to manage machines.
  public let machineManage = RycoColorToken.machineManage.color
  /// The activity indicator.
  public let spinner = RycoColorToken.spinner.color
}

extension ShapeStyle where Self == Color {
  /// Ryco's palette.
  public static var ryco: RycoPalette { .shared }
}
