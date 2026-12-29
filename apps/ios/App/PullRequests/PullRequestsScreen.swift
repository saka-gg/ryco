import RycoDesign
import RycoRuntime
import SwiftUI

/// The Pull requests tab: one repository's pull requests, picked among those of every machine.
struct PullRequestsScreen: View {
  var body: some View { PullRequestListScreen(environmentId: nil, projectId: nil) }
}

/// The list, for the tab or for one project.
struct PullRequestListScreen: View {
  let environmentId: String?
  let projectId: String?

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var viewId = UUID().uuidString.lowercased()

  var body: some View {
    TopicReader(
      PullRequestsListTopic(viewId: viewId, environmentId: environmentId, projectId: projectId)
    ) { store, state in
      PullRequestList(store: store, state: state, viewId: viewId, isTab: projectId == nil)
    }
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(PullRequestsSetOnScreenCommand(viewId: viewId, onScreen: isInFront))
    }
  }

  /// Nothing covers the list.
  private var isInFront: Bool {
    guard router.top === stage else { return false }
    guard let environmentId, let projectId else { return stage.path.isEmpty }
    return (stage.path.last ?? stage.root)
      == AnyRoute(ProjectPullRequestsRoute(environmentId: environmentId, projectId: projectId))
  }
}
