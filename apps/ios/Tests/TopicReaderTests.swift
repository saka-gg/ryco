import SwiftUI
import Testing

@testable import Ryco
@testable import RycoRuntime

/// Against a core of a few lines that counts how often it is asked for a topic.
@MainActor @Suite struct TopicReaderTests {
  /// Loading, failed, showing, failed over content and showing again are different
  /// views. None of them may subscribe anew: that starts over with loading, forever.
  /// SwiftUI may build a view differently alone and as one of a stack's or a list's children.
  @Test(arguments: Place.allCases)
  func whatItShowsDoesNotSubscribeAgain(place: Place) async throws {
    let core = try countingCore()
    await core.start()
    let screen = Screen()
    // Without a scene a list draws nothing.
    let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(
      rootView: Host(screen: screen, place: place).environment(core))
    window.isHidden = false
    defer { window.isHidden = true }

    // The core fails the first request and answers a retry.
    try await settle()
    #expect(screen.shown == 0)
    var count = try await subscriptions(core)
    #expect(count == 1)

    try await tell(core, "snapshot")
    #expect(screen.shown > 0)
    count = try await subscriptions(core)
    #expect(count == 1)

    try await tell(core, "failed")
    try await tell(core, "snapshot")
    count = try await subscriptions(core)
    #expect(count == 1)

    // Another topic is one more subscription.
    screen.environmentID = "b"
    try await settle()
    try await tell(core, "snapshot")
    count = try await subscriptions(core)
    #expect(count == 2)
  }

  enum Place: CaseIterable { case alone, stack, lazyStack, list, navigation, sheet }

  @MainActor @Observable final class Screen {
    var environmentID = "a"
    @ObservationIgnored var shown = 0
  }

  private struct Host: View {
    let screen: Screen
    let place: Place

    var body: some View {
      switch place {
      case .alone: reader
      case .stack: VStack { reader }
      case .lazyStack: ScrollView { LazyVStack { reader } }
      case .list: List { reader }
      case .navigation: NavigationStack { reader.navigationTitle("Topic") }
      case .sheet: Color.clear.sheet(isPresented: .constant(true)) { reader }
      }
    }

    private var reader: some View {
      TopicReader(ConnectionMachineTopic(environmentId: screen.environmentID)) { _, _ in
        Text("Shown").onAppear { screen.shown += 1 }
      }
    }
  }

  /// Long enough for SwiftUI to draw and for a wrong second subscription to be made.
  private func settle() async throws { try await Task.sleep(for: .milliseconds(400)) }

  /// Has the core send a message to the newest subscription.
  private func tell(_ core: RycoCore, _ kind: String) async throws {
    _ = try await core.run(ConnectionPairCommand(link: kind, label: ""))
    try await settle()
  }

  private func subscriptions(_ core: RycoCore) async throws -> Int? {
    Int(try await core.run(ConnectionPairCommand(link: "count", label: "")).environmentId)
  }

  private func countingCore() throws -> RycoCore {
    let script = """
      const send = (kind, id, body) => globalThis.__rycoHost.send(kind, id, JSON.stringify(body));
      const bodies = {
        snapshot: { seq: 1, state: { loading: false, page: null, iconChoices: [] }, lists: {} },
        failed: { error: { code: "internal", message: "Something went wrong." } },
      };
      let count = 0;
      let newest = 0;
      globalThis.__rycoCore = {
        callbacks: {},
        start() { send("ready", 0, { protocol: 1, epoch: "test", contracts: {} }); },
        receive(json) {
          const message = JSON.parse(json);
          if (message.type === "subscribe") {
            count += 1;
            newest = message.id;
            send("failed", newest, bodies.failed);
          } else if (message.type === "command") {
            const kind = message.payload.link;
            if (kind in bodies) send(kind, newest, bodies[kind]);
            send("result", message.id, { value: { environmentId: String(count), label: "" } });
          }
        },
      };
      """
    let file = FileManager.default.temporaryDirectory
      .appending(path: "counting-core-\(UUID().uuidString).js")
    try script.write(to: file, atomically: true, encoding: .utf8)
    var configuration = CoreConfiguration(
      script: .file(file), variant: .development, appVersion: "0", deviceLabel: "Test")
    configuration.allowsMissingFingerprints = true
    return RycoCore(configuration: configuration, services: .inMemory())
  }
}
