import RycoRuntime
import Testing

@testable import Ryco

@MainActor @Suite struct NavigationTests {
  /// Every parameter the route table has a name for.
  private let parameters = Dictionary(
    uniqueKeysWithValues: [
      "automationId", "entryKey", "environmentId", "instanceId", "key", "mode", "nodeId", "number",
      "path", "projectId", "runId", "taskId", "threadId",
    ].map { ($0, "1") })

  @Test(arguments: NavigationRouteName.allCases)
  func everyRouteOpensFromALink(name: NavigationRouteName) throws {
    let route = try #require(AnyRoute(name: name, parameters: parameters))
    #expect(route.name == name)
  }

  @Test func aLinkThatLacksAParameterOpensNothing() {
    #expect(AnyRoute(name: .thread, parameters: ["environmentId": "1"]) == nil)
  }

  /// A Hub machine's link also names it as the Hub does.
  @Test func aMachinesLinkMayNameItsNode() throws {
    let link = try #require(
      AnyRoute(name: .settingsMachine, parameters: ["environmentId": "e", "nodeId": "n"]))
    #expect(link == AnyRoute(SettingsMachineRoute(environmentId: "e", nodeId: "n")))
    let plain = try #require(AnyRoute(name: .settingsMachine, parameters: ["environmentId": "e"]))
    #expect(plain == AnyRoute(SettingsMachineRoute(environmentId: "e")))
  }

  @Test func onlyTheScreenOnTopIsClosedByName() {
    router.open(SettingsMachinesRoute())
    router.open(SettingsAccountRoute())
    router.close(.settingsMachines)
    #expect(chats.path.count == 2)
    router.close(.settingsAccount)
    #expect(chats.path.map(\.name) == [.settingsMachines])
  }

  private let router = Router()
  private var chats: Stage { router.stage(of: .chats) }
  private func thread(_ id: String) -> ThreadRoute {
    ThreadRoute(environmentId: "1", threadId: id)
  }

  @Test func aTabsLinkIsFollowedOnce() {
    let usage = router.stage(of: .usage)
    #expect(usage.takeLink() == nil)
    router.openTab(.usage, parameters: ["tab": "limits"])
    #expect(usage.takeLink() == ["tab": "limits"])
    #expect(usage.takeLink() == nil)
    // The same link again.
    router.openTab(.usage, parameters: ["tab": "limits"])
    #expect(usage.takeLink() == ["tab": "limits"])
  }

  @Test func aSheetHasItsOwnStack() {
    router.open(thread("a"))
    router.open(NewTaskRoute())
    router.open(SettingsAboutRoute())
    #expect(chats.path.map(\.name) == [.thread])
    #expect(chats.modal?.root?.name == .newTask)
    #expect(chats.modal?.path.map(\.name) == [.settingsAbout])
    router.close()
    router.close()
    #expect(chats.modal == nil)
    #expect(chats.path.count == 1)
  }

  /// A share joins the task that is being written, also below another sheet.
  @Test func aTaskThatIsBeingWrittenIsKnown() {
    #expect(!router.hasNewTask)
    router.open(NewTaskRoute())
    #expect(router.hasNewTask)
    router.open(ConnectionsRoute())
    #expect(router.hasNewTask)
    router.openOverSheets(SettingsMachinesRoute())
    #expect(!router.hasNewTask)
  }

  @Test func aPlaceReplacesItsKindAndClosesTheSheets() {
    router.open(thread("a"))
    router.open(NewTaskRoute())
    router.open(thread("b"))
    #expect(chats.modal == nil)
    #expect(chats.path == [AnyRoute(thread("b"))])
    router.open(ThreadFilesRoute(environmentId: "1", threadId: "b"))
    router.open(thread("c"))
    #expect(chats.path.map(\.name) == [.thread, .threadFiles, .thread])
  }

  @Test func aTapOnTheOpenTabGoesBackAndThenToTheTop() {
    router.open(thread("a"))
    router.select(.chats)
    #expect(chats.path.isEmpty)
    #expect(chats.scrollsToTop == 0)
    router.select(.chats)
    #expect(chats.scrollsToTop == 1)
    router.select(.usage)
    #expect(router.tab == .usage)
  }

  @Test func aLinkToATabShowsItsFirstScreen() {
    router.open(NewTaskRoute())
    router.openTab(.usage, parameters: ["tab": "limits"])
    #expect(chats.modal == nil)
    #expect(router.stage(of: .usage).parameters == ["tab": "limits"])
    router.reset()
    #expect(router.tab == .chats)
    #expect(router.stage(of: .usage).parameters.isEmpty)
  }
}
