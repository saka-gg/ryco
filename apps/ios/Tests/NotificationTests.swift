import Foundation
import RycoRuntime
import Testing
import UserNotifications

@testable import Ryco

@MainActor @Suite(.serialized) struct NotificationTests {
  private static func response(_ id: String = "1") -> NotificationsRespondCommand {
    NotificationsRespondCommand(
      environmentId: "m", threadId: "t", responseId: id, actionId: nil, text: nil, turnId: nil,
      requestId: nil, shown: .init(title: "Finished", body: "Chat", previewsAlways: true))
  }

  private let setup = """
    topics["access.gate"] = { state: { status: "unlocked" }, lists: {} };
    const responses = [];
    answer["notifications.respond"] = ({ responseId }, give) => {
      const isNew = !responses.includes(responseId);
      responses.push(responseId);
      give({ link: isNew ? "threads/m/t" : null });
    };
    answer["navigation.resolveLink"] = ({ url }, give) => give({
      target: {
        kind: "route", route: "Thread",
        parameters: { environmentId: url.split("/")[1], threadId: url.split("/")[2] },
      },
      whileLocked: "wait",
    });
    """

  /// A tap can launch the app, long before its core runs.
  @Test func aTapThatLaunchedTheAppOpensItsChat() async throws {
    let inbox = NotificationInbox.shared
    let file = FileManager.default.temporaryDirectory.appending(path: "later-\(UUID()).js")
    let core = RycoCore(configuration: ScriptedCore.configuration(file), services: .inMemory())
    let model = AppModel(launch: LaunchOptions(), core: core)
    try await eventually("The core found a script.") {
      if case .failed = core.phase { true } else { false }
    }
    inbox.onResponse?(Self.response())
    try FileManager.default.copyItem(at: ScriptedCore.script(setup), to: file)
    await core.restart()
    try await eventually("The core did not start.") { core.phase == .running }
    await model.readLinks()
    try await eventually("The gate never came.") { model.gate.state != nil }
    model.gateDidChange()
    let chat = NotificationsChat(environmentId: "m", threadId: "t")
    try await eventually("The tap was lost.") { model.router.chatInFront == chat }

    // The same tap once more is no other visit.
    model.router.close()
    await model.open(Self.response())
    #expect(model.router.chatInFront == nil)
    await model.open(Self.response("2"))
    #expect(model.router.chatInFront == chat)
  }

  @Test func theChatInFrontIsTheOneWithNothingAboveIt() {
    let router = Router()
    #expect(router.chatInFront == nil)
    router.open(ThreadRoute(environmentId: "m", threadId: "t"))
    #expect(router.chatInFront == NotificationsChat(environmentId: "m", threadId: "t"))
    router.open(SettingsNotificationsRoute())
    #expect(router.chatInFront == nil)
    router.close()
    #expect(router.chatInFront != nil)
    router.reset()
    #expect(router.chatInFront == nil)
  }

  @Test func aResponseSaysWhatStoodThere() throws {
    let content = UNMutableNotificationContent()
    content.title = "Needs approval"
    content.body = "Run command: ls"
    content.userInfo = [
      "environmentId": "m", "threadId": "t", "kind": "approval", "requestId": "r",
    ]
    func command(_ action: String) -> NotificationsRespondCommand? {
      NotificationInbox.command(
        actionId: action, text: nil, content: content, responseId: "1", previewsAlways: false)
    }
    let approve = try #require(command("ryco.approve"))
    #expect(approve.actionId == "ryco.approve" && approve.requestId == "r")
    #expect(
      approve.shown
        == .init(title: "Needs approval", body: "Run command: ls", previewsAlways: false))
    #expect(try #require(command(UNNotificationDefaultActionIdentifier)).actionId == nil)
    #expect(command(UNNotificationDismissActionIdentifier) == nil)
    // One the extension could not open names no chat.
    content.userInfo = ["ryco": ["e": "m"]]
    #expect(try #require(command("ryco.approve")).threadId == nil)
  }

  @Test func theButtonsOpenTheApp() throws {
    let category = SystemNotifications.category(
      .init(
        id: "c",
        actions: [
          .init(
            id: "reply", title: "Reply", input: .init(buttonTitle: "Send", placeholder: "Message"),
            authenticationRequired: true, destructive: false),
          .init(
            id: "deny", title: "Deny", input: nil, authenticationRequired: true, destructive: true),
        ]))
    let reply = try #require(category.actions.first as? UNTextInputNotificationAction)
    #expect(reply.textInputButtonTitle == "Send")
    #expect(reply.options == [.foreground, .authenticationRequired])
    #expect(category.actions[1].options == [.foreground, .authenticationRequired, .destructive])
  }

  @Test func onlyATokenNobodyAskedForIsNews() async throws {
    var asked = 0
    let registration = RemoteRegistration { asked += 1 }
    var news = 0
    let following = Task { for await _ in registration.changes { news += 1 } }
    defer { following.cancel() }
    async let first = registration.currentToken()
    async let second = registration.currentToken()
    try await eventually("Nobody asked.") { asked == 2 }
    registration.finish(.success("a"))
    #expect(try await [first, second] == ["a", "a"])
    registration.finish(.success("a"))
    registration.finish(.success("b"))
    try await eventually("The new token went unnoticed.") { news == 1 }

    let waiting = Task { try await registration.currentToken() }
    try await eventually("Nobody asked again.") { asked == 3 }
    waiting.cancel()
    await #expect(throws: CancellationError.self) { try await waiting.value }
    #expect(news == 1)
  }

  /// The simulator signs the app and its extension for the groups they share, as a team does.
  @Test func theAppCanKeepWhatItSharesWithTheExtension() async throws {
    let push = try #require(
      CoreConfiguration.thisBuild(script: .file(URL(filePath: "/")), hub: nil).push)
    #expect(push.topic == Bundle.main.bundleIdentifier && push.environment == .sandbox)
    let keys = SharedPushKeys()
    let key = try await keys.ensure()
    #expect(key.enrollmentId == nil)
    try await keys.setRegistration(enrollmentId: "e", sound: true)
    #expect(try await keys.read() == .init(publicKey: key.publicKey, enrollmentId: "e"))
    try await keys.delete()
    #expect(try await keys.read() == nil)
    await #expect(throws: (any Error).self) {
      try await keys.setRegistration(enrollmentId: "e", sound: true)
    }
  }
}
