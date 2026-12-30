import RycoDesign
import RycoRuntime
import SwiftUI

/// The workspace: the native tab bar with a navigation stack in each tab.
struct RootTabs: View {
  @Environment(Router.self) private var router
  @Environment(RycoCore.self) private var core
  /// The chats that wait for the person: the number on the tab while another one is open.
  @State private var waiting: TopicStore<ChatsWaitingTopic>?

  init() {
    let badge = UITabBarItem.appearance()
    badge.badgeColor = UIColor(.ryco.primary)
    badge.setBadgeTextAttributes(
      [.foregroundColor: UIColor(.ryco.primaryForeground)], for: .normal)
  }

  var body: some View {
    TabView(selection: Binding { router.tab } set: { router.select($0) }) {
      ForEach(NavigationTab.allCases, id: \.self) { tab in
        Tab(value: tab) {
          StageView(stage: router.stage(of: tab)) {
            tab.screen
              .navigationTitle(tab.title)
              .navigationBarTitleDisplayMode(.inline)
              // The rows of Chats go under the bar's glass as they are.
              .tabBarFade(isShown: tab != .chats)
              .screenBackground()
          }
          // The bar's tint is not the content's.
          .tint(.ryco.accent)
        } label: {
          tab.icon(isSelected: router.tab == tab)
            .environment(\.symbolVariants, .none)
        }
        .badge(tab == .chats && router.tab != .chats ? waiting?.state?.count ?? 0 : 0)
        .accessibilityLabel(label(of: tab))
        .accessibilityIdentifier("tab.\(tab.rawValue)")
      }
    }
    .tint(.ryco.primary)
    .onAppear {
      LaunchMark.workspace.reached()
      waiting = waiting ?? core.subscribe(to: ChatsWaitingTopic())
    }
  }

  private func label(of tab: NavigationTab) -> String {
    guard tab == .chats, let waiting = waiting?.state, waiting.count > 0 else { return tab.title }
    return "\(tab.title), \(waiting.accessibilityLabel)"
  }
}

extension NavigationTab {
  /// Each tab's first screen lives in its feature's directory.
  @MainActor @ViewBuilder fileprivate var screen: some View {
    switch self {
    case .chats: ChatsScreen()
    case .tasks: TasksScreen()
    case .pullRequests: PullRequestsScreen()
    case .usage: UsageScreen()
    case .settings: SettingsScreen()
    }
  }

  /// The bar shows icons only; VoiceOver reads this.
  fileprivate var title: String {
    switch self {
    case .chats: "Chats"
    case .tasks: "Tasks"
    case .pullRequests: "Pull requests"
    case .usage: "Usage"
    case .settings: "Settings"
    }
  }

  fileprivate func icon(isSelected: Bool) -> Image {
    switch self {
    case .chats: Image(systemName: isSelected ? "text.bubble.fill" : "text.bubble")
    case .tasks: Image(systemName: "checklist")
    case .pullRequests: Image(.tabPullRequest)
    case .usage: Image(systemName: "chart.bar.xaxis")
    case .settings: Image(systemName: isSelected ? "gearshape.fill" : "gearshape")
    }
  }
}
