import RycoDesign
import RycoRuntime
import Testing

@testable import Ryco

@Suite struct ChatsMachineTests {
  @Test(arguments: ChatsMachineKind.allCases)
  func theDesignKnowsEveryKind(kind: ChatsMachineKind) {
    #expect(RycoMachineKind(rawValue: kind.rawValue) != nil)
  }

  @Test(arguments: UsageMachineKind.allCases)
  func theDesignKnowsEveryKind(kind: UsageMachineKind) {
    #expect(RycoMachineKind(rawValue: kind.rawValue) != nil)
  }

  @Test(arguments: NewTaskMachineKind.allCases)
  func theDesignKnowsEveryKind(kind: NewTaskMachineKind) {
    #expect(RycoMachineKind(rawValue: kind.rawValue) != nil)
  }
}

@MainActor @Suite struct ChatsScrollMemoryTests {
  @Test func remembersAFilterOnlyForTheSameList() {
    let memory = ChatsScrollMemory()
    memory.record(120, of: .all, listKey: "all|")
    memory.record(40, of: .done, listKey: "done|")
    #expect(memory.offset(of: .all, listKey: "all|") == 120)
    #expect(memory.offset(of: .done, listKey: "done|") == 40)
    // Another machine starts at the top.
    #expect(memory.offset(of: .all, listKey: "all|studio") == 0)
    memory.record(-30, of: .all, listKey: "all|")
    #expect(memory.offset(of: .all, listKey: "all|") == 0)
  }
}
