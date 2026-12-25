import RycoDesign
import RycoRuntime
import SwiftUI

/// The workspace: the native tab bar with a navigation stack in each tab.
struct RootTabs: View {
  @Environment(Router.self) private var router

  var body: some View {
    TabView(selection: Binding { router.tab } set: { router.select($0) }) {
      ForEach(NavigationTab.allCases, id: \.self) { tab in
        Tab(value: tab) {
          StageView(stage: router.stage(of: tab)) {
            tab.screen
              .navigationTitle(tab.title)
              .navigationBarTitleDisplayMode(.inline)
              .tabBarFade()
              .screenBackground()
          }
          // The bar's tint is not the content's.
          .tint(.ryco.accent)
        } label: {
          tab.icon(isSelected: router.tab == tab)
            .environment(\.symbolVariants, .none)
        }
        .accessibilityLabel(tab.title)
        .accessibilityIdentifier("tab.\(tab.rawValue)")
      }
    }
    .tint(.ryco.primary)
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
