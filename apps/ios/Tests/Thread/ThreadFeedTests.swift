import RycoDesign
@testable import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The feed over rows that come from a core.
@MainActor @Suite struct ThreadFeedTests {
  private static let topic = ThreadTimelineTopic(environmentId: "e", threadId: "t")

  private static let setup = """
    const row = (id, text) => ({
      id, createdAt: "2026-12-24T10:00:00.000Z", kind: "assistant", text, streaming: false,
      message: {
        messageId: id, steered: false, sending: false, fold: null, contexts: [], attachments: [],
        wholeTextLabel: null, canCopy: true, canEdit: false, canUndoFiles: false, changes: null,
      },
      work: null, plan: null, exchange: null, marker: null,
    });
    topics["thread.timeline"] = {
      state: {
        phase: "ready", emptyState: null,
        older: { available: false, loading: false, failed: false, label: "" },
        live: { working: false, turnId: null, runningSince: null, arriving: false, lastSentRowId: null },
      },
      lists: { rows: [row("a", "One line."), row("b", "One line.")], steps: [] },
    };
    """

  private final class Shown { var store: TopicStore<ThreadTimelineTopic>? }

  private struct Host: View {
    let core: RycoCore
    var shown = Shown()
    @State private var feed = ThreadFeedModel()

    var body: some View {
      TopicReader(ThreadFeedTests.topic) { store, state in
        let _ = shown.store = store
        ThreadFeed(
          store: store, state: state, model: feed,
          actions: ThreadActions(core: core, environmentId: "e", threadId: "t"), insets: EdgeInsets())
      }
      .environment(core)
      .environment(Router())
      .environment(ReplyReader(core: core))
    }
  }

  @Test func aRowThatWentAndCameBackIsDrawnAnew() async throws {
    let script = try ScriptedCore(Self.setup)
    await script.core.start()
    let shown = Shown()
    let window = try TestWindow(Host(core: script.core, shown: shown))
    defer { window.close() }
    func height() -> CGFloat {
      window.first(FeedListView.self)?.cellForItem(at: IndexPath(item: 1, section: 0))?.frame.height
        ?? 0
    }
    try await eventually("The rows never appeared.") { height() > 10 }
    let before = height()
    // Both before the next frame, as when the main thread was busy.
    let store = try #require(shown.store)
    let text = String(repeating: #"A line.\n\n"#, count: 12)
    let row = try await script.play("JSON.stringify(row('b', '\(text)'))")
    for change in [
      #"{"splice":{"at":1,"remove":1,"insert":[]}}"#,
      #"{"upsert":[\#(row)],"splice":{"at":1,"remove":0,"insert":["b"]}}"#,
    ] {
      let sequence = change.contains("upsert") ? 3 : 2
      store.apply(
        TopicUpdate(
          kind: .delta, body: Data(#"{"seq":\#(sequence),"lists":{"rows":\#(change)}}"#.utf8)))
    }
    #expect(store.lists.rows.rows.count == 2)
    try await eventually("The row still shows its old text.") { height() > before + 200 }
  }

  /// Prints the longest time the main thread was busy at once while a page of older messages came
  /// in, decoding included. A debug build in the simulator: for comparing, so the limit is wide.
  @Test(arguments: [false, true]) func aPageOfOlderMessagesCosts(isPrepared: Bool) async throws {
    var longest: [Duration] = []
    for run in 0..<7 {
      let script = try ScriptedCore(
        Self.setup + """
          const parts = [
            "A short line.",
            "A longer paragraph that takes several lines on a phone. ".repeat(8),
            "A list:\\n\\n- first **bold** entry\\n- second with `code`\\n- third\\n",
            "Some code:\\n\\n```ts\\nconst a = 1;\\nconst b = 2;\\nexport const c = a + b;\\n```\\n",
            "A table:\\n\\n| Name | Value |\\n| --- | --- |\\n| one | 1 |\\n",
          ];
          const page = (name) => Array.from({ length: 60 }, (_, index) => row(
            `${name}${index}`,
            `Reply ${index} of ${name}, run \(run)\(isPrepared). ${parts[index % 5]}\\n\\n${parts[(index + 1) % 5]}`));
          topics["thread.timeline"].lists.rows = page("new");
          """)
      await script.core.start()
      let window = try TestWindow(Host(core: script.core))
      defer { window.close() }
      try await eventually("The rows never appeared.") {
        window.first(FeedListView.self)?.visibleCells.isEmpty == false
      }
      let list = try #require(window.first(FeedListView.self))
      list.scrollViewWillBeginDragging(list)
      while list.contentOffset.y > 0 {
        list.contentOffset.y -= 300
        try await Task.sleep(for: .milliseconds(5))
      }
      list.contentOffset.y = 0
      list.scrollViewDidEndDragging(list, willDecelerate: false)
      try await Task.sleep(for: .milliseconds(500))

      if isPrepared {
        let texts = try JSONDecoder().decode(
          [String].self, from: Data(try await script.play("JSON.stringify(page('old').map(({ text }) => text))").utf8))
        await ThreadText.prepare(
          texts, width: 400, typography: RycoTypography(), wrapsCode: false)
      }
      let busy = BusyMeter()
      try await script.play(
        """
        const older = page("old");
        delta("thread.timeline", { lists: { rows: {
          upsert: older, splice: { at: 0, remove: 0, insert: older.map(({ id }) => id) } } } });
        """)
      try await eventually("The page never appeared.") { list.numberOfItems(inSection: 0) == 120 }
      try await Task.sleep(for: .milliseconds(300))
      longest.append(busy.stop())
    }
    let ms = longest.map { $0 / .milliseconds(1) }.sorted()
    print(
      String(format: "PERF 60 older rows from the core\(isPrepared ? ", laid out before" : ""): median %.1f ms, worst %.1f ms", ms[3], ms[6]))
    #expect(ms[3] < 400)
  }
}

/// The longest turn of the main run loop.
@MainActor final class BusyMeter {
  private var observer: CFRunLoopObserver?
  private var woke = ContinuousClock.now
  private var longest = Duration.zero

  init() {
    let activities: CFRunLoopActivity = [.afterWaiting, .beforeWaiting]
    observer = CFRunLoopObserverCreateWithHandler(nil, activities.rawValue, true, .max) {
      [weak self] _, activity in
      MainActor.assumeIsolated {
        guard let self else { return }
        if activity == .afterWaiting {
          self.woke = .now
        } else {
          self.longest = max(self.longest, .now - self.woke)
        }
      }
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
  }

  func stop() -> Duration {
    CFRunLoopObserverInvalidate(observer)
    return longest
  }
}
