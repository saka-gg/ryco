import RycoDesign
import RycoRuntime
import SwiftUI

/// The place of the composer: the composer's view replaces this one's body.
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
/// - In a chat that is only a saved copy (`header.cached`) it still has its place; what it then
///   allows is for its own topic to say.
struct ThreadComposerSlot: View {
  let header: ThreadHeaderTopic.State

  var body: some View {
    Color.clear.frame(height: .ryco.x2)
  }
}
