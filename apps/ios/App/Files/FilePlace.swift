import RycoRuntime
import SwiftUI

/// The folder files are browsed in: that of a chat, or that of a project.
struct FilePlace: Hashable {
  let environmentId: String
  var threadId: String?
  var projectId: String?

  func route(to path: String, line: String? = nil) -> any AppRoute {
    if let threadId {
      return ThreadFileRoute(
        environmentId: environmentId, threadId: threadId, path: path, line: line)
    }
    return ProjectFileRoute(
      environmentId: environmentId, projectId: projectId ?? "", path: path, line: line)
  }

  func bytes(of path: String) -> FilesBytesCommand {
    FilesBytesCommand(
      environmentId: environmentId, threadId: threadId, projectId: projectId, path: path)
  }

  /// Puts a file into the chat's composer and goes there; from a project, into a new chat.
  @MainActor func mention(_ path: String, core: RycoCore, router: Router) {
    Task {
      let answer = await core.attempt(
        FilesMentionCommand(
          environmentId: environmentId, threadId: threadId, projectId: projectId, path: path))
      guard let answer else { return }
      if let formId = answer.newChatFormId {
        router.open(
          NewTaskRoute(environmentId: environmentId, projectId: projectId, formId: formId))
      } else if let threadId {
        router.goBack(to: ThreadRoute(environmentId: environmentId, threadId: threadId)) {
          $0.environmentId == environmentId && $0.threadId == threadId
        }
      }
    }
  }
}
