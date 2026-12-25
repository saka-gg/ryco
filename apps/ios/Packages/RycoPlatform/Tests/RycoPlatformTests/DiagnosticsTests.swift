import Foundation
import Testing

@testable import RycoPlatform

@Suite struct DiagnosticsTests {
  @Test func keepsOneTextAndRemovesIt() async throws {
    let url = URL.temporaryDirectory.appending(path: "\(UUID().uuidString)/crashes.json")
    let file = CrashLogFile(url: url)
    #expect(try await file.read() == nil)
    try await file.write(nil)
    try await file.write("first")
    try await file.write("second")
    #expect(try await CrashLogFile(url: url).read() == "second")
    try await file.write(nil)
    #expect(!FileManager.default.fileExists(atPath: url.path))
  }

  @Test func readsTheThreadThatCrashed() {
    let tree = """
      {"callStackPerThread": true, "callStacks": [
        {"threadAttributed": false, "callStackRootFrames": [{"binaryName": "Other"}]},
        {"threadAttributed": true, "callStackRootFrames": [
          {"binaryName": "Ryco", "offsetIntoBinaryTextSegment": 12, "address": 7,
           "subFrames": [{"binaryName": "UIKitCore", "offsetIntoBinaryTextSegment": 34}]}]}]}
      """
    #expect(CrashReport.stack(from: Data(tree.utf8)) == "at Ryco + 0xc\nat UIKitCore + 0x22")
    #expect(CrashReport.stack(from: Data("{}".utf8)) == nil)
  }
}
