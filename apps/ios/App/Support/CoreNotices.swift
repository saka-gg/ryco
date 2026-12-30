import RycoDesign
import RycoRuntime
import SwiftUI

/// What did not work and has no place of its own on screen: one line at the top of the screen, over
/// sheets as well, until it is dismissed or a few seconds have passed.
@MainActor @Observable final class CoreNotices {
  static let shared = CoreNotices()
  @ObservationIgnored weak var words: TopicStore<NavigationTextsTopic>?
  var texts: NavigationTextsTopic.State { words?.state ?? .startup }

  struct Notice: Equatable, Identifiable {
    let id: Int
    let title: String
    let detail: String
  }

  private(set) var current: Notice?

  @ObservationIgnored private var count = 0
  @ObservationIgnored private var window: NoticeWindow?
  @ObservationIgnored private var leaving: Task<Void, Never>?

  /// The newest replaces the one on screen. The same again only stays longer.
  func say(_ title: String, detail: String) {
    if current?.title != title || current?.detail != detail {
      count += 1
      current = Notice(id: count, title: title, detail: detail)
      show()
      AccessibilityNotification.Announcement("\(title). \(detail)").post()
    }
    leaving?.cancel()
    leaving = Task { [weak self] in
      // Long enough to read; VoiceOver has read it out.
      try? await Task.sleep(for: .seconds(8))
      if !Task.isCancelled { self?.dismiss() }
    }
  }

  func dismiss() {
    leaving?.cancel()
    current = nil
    window?.isHidden = true
    window = nil
  }

  private func show() {
    guard let current else { return }
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
    else { return }
    window?.isHidden = true
    window = NoticeWindow(current, over: scene) { [weak self] in self?.dismiss() }
  }
}

/// No larger than the notice, so everything around it can still be touched.
private final class NoticeWindow: UIWindow {
  init(_ notice: CoreNotices.Notice, over scene: UIWindowScene, onDismiss: @escaping () -> Void) {
    super.init(windowScene: scene)
    let app = scene.keyWindow
    let screen = app?.bounds.width ?? scene.screen.bounds.width
    let host = UIHostingController(rootView: NoticeView(notice: notice, onDismiss: onDismiss).rycoRoot())
    host.view.backgroundColor = .clear
    host.safeAreaRegions = []
    let width = min(screen - 2 * .ryco.x3, 480)
    let height = host.sizeThatFits(in: CGSize(width: width, height: .infinity)).height
    frame = CGRect(
      x: (screen - width) / 2,
      y: (app?.safeAreaInsets.top ?? 0) + .ryco.x1, width: width, height: height)
    backgroundColor = .clear
    // The app may show another appearance than the system's.
    overrideUserInterfaceStyle = app?.overrideUserInterfaceStyle ?? .unspecified
    windowLevel = .alert - 1
    rootViewController = host
    isHidden = false
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }
}

private struct NoticeView: View {
  let notice: CoreNotices.Notice
  let onDismiss: () -> Void

  var body: some View {
    Button(action: onDismiss) {
      RycoNotice(notice.detail, title: notice.title, tone: .danger)
    }
    .buttonStyle(.rycoPress)
    .accessibilityHint(CoreNotices.shared.texts.dismissHint)
    .accessibilityIdentifier("core.notice")
  }
}
