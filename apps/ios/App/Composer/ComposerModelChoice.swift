import RycoRuntime
import SwiftUI

/// The model a picker is about, and how it changes it: the one of the chat's next message, or of
/// the chat's side chat.
@MainActor struct ComposerModelChoice {
  let core: RycoCore
  let environmentId: String
  let threadId: String
  let place: ComposerModelPlace
  /// Read while a view is drawn, so that the view follows it.
  let control: () -> ComposerModelControl?
  let isEnabled: () -> Bool

  func pick(_ rowId: String) {
    core.send(
      ComposerPickModelCommand(
        environmentId: environmentId, threadId: threadId, place: place, rowId: rowId))
  }

  func toggleFavorite(_ rowId: String) {
    core.send(
      ComposerToggleFavoriteModelCommand(
        environmentId: environmentId, threadId: threadId, place: place, rowId: rowId))
  }

  func tune(_ change: ComposerTuningChange, _ value: String = "") async {
    await core.attempt(
      ComposerSetTuningCommand(
        environmentId: environmentId, threadId: threadId, place: place, change: change,
        value: value))
  }
}
