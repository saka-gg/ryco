import RycoDesign
import RycoRuntime
import SwiftUI

/// The composer's place on the chat screen.
///
/// What the screen does for it and needs from it:
///
/// - It is the last view of the screen's bottom safe area inset, under the notices and the request
///   cards. It has the screen's whole width, brings its own margins and is as tall as it likes. The
///   list keeps its end above it when that height changes; an animated change is followed with the
///   same animation.
/// - It stays clear of the home indicator and the keyboard by itself, because the inset lies in the
///   safe area: no keyboard notifications, no offsets, and no `ignoresSafeArea(.keyboard)`, which
///   would leave the list's end behind the keyboard. Dragging the list down closes the keyboard.
/// - The list scrolls under it. What it draws behind itself may be glass; the rest must be clear.
/// - `ThreadFeedModel` is in the environment. Call `jumpToLatest()` when the reader sends, so the
///   list goes to the end and follows again also for a message that waits in the queue. A message
///   the machine takes at once has the same effect without the call.
/// - `ThreadActions` is in the environment and names the machine and the chat. The composer gets a
///   new identity when another chat opens on the same screen, so its state never moves along.
/// - In a chat that is only a saved copy it still has its place; its own topic says what it allows.
/// - It shrinks while the reader scrolls back, for which the list tells `ThreadFeedModel.onScroll`.
struct ThreadComposerSlot: View {
  let core: RycoCore

  @Environment(ThreadActions.self) private var chat
  @Environment(ThreadFeedModel.self) private var feed
  @State private var shrink = ComposerShrink()

  var body: some View {
    ComposerView(
      core: core, environmentId: chat.environmentId, threadId: chat.threadId, shrink: shrink,
      onSideChat: { chat.sheet = .sideChat }, onGoal: { chat.sheet = .goal },
      onContext: { chat.sheet = .context },
      onJumpToLatest: feed.jumpToLatest
    )
    .onAppear {
      feed.onScroll = { [shrink] scroll in
        shrink.didScroll(
          to: scroll.offset, distanceFromEnd: scroll.distanceFromEnd, byReader: scroll.byReader)
      }
    }
  }
}
