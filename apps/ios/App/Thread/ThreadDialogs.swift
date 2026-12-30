import RycoDesign
import RycoRuntime
import SwiftUI

extension View {
  /// What the chat's actions ask, say and open.
  func threadDialogs(_ actions: ThreadActions) -> some View {
    modifier(ThreadDialogs(actions: actions))
  }
}

private struct ThreadDialogs: ViewModifier {
  @Bindable var actions: ThreadActions
  @State private var path = ""

  func body(content: Content) -> some View {
    content
      .rycoAlert(
        actions.notice?.title ?? "", isPresented: $actions.notice.isSome(), presenting: actions.notice
      ) { _ in
      } message: {
        Text($0.detail)
      }
      .rycoAlert(
        actions.revert?.choice.title ?? "", isPresented: $actions.revert.isSome(),
        presenting: actions.revert
      ) { revert in
        ForEach(revert.choice.options, id: \.mode) { option in
          Button(option.label, role: option.destructive ? .destructive : nil) {
            actions.carryOut(revert, option.mode)
          }
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text($0.choice.message)
      }
      .rycoAlert(
        "Save to workspace", isPresented: $actions.planFile.isSome(), presenting: actions.planFile
      ) { file in
        TextField("Path", text: $path)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .onAppear { path = file.path }
        Button("Save") { actions.savePlan(.init(planId: file.planId, path: path)) }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text("Where to write the plan, from the chat's folder.")
      }
      .threadViewer($actions.opened)
      .threadShare($actions.sharedFile)
      .pageQuestion(of: actions.askingPage)
      .sheet(item: $actions.sheet) { sheet in
        switch sheet {
        case .agents: ThreadAgentsSheet()
        case .artifacts: ThreadArtifactsSheet()
        case .context: ThreadContextSheet()
        case .goal: ThreadGoalSheet()
        case .pullRequestWatch: ThreadWatchSheet()
        case .sideChat: ThreadSideChatSheet()
        case .fork(let messageId): ThreadForkSheet(messageId: messageId)
        }
      }
  }
}
