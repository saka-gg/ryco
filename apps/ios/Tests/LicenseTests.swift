import Foundation
import Testing

@testable import Ryco

@MainActor @Suite struct LicenseTests {
  @Test func theBuildPutTheListIntoTheApp() throws {
    let licenses = try #require(License.all)
    #expect(licenses.contains { $0.name == "swift-cmark" })
    #expect(Set(licenses.map(\.id)).count == licenses.count)
    #expect(licenses.allSatisfy { !$0.notice.isEmpty })
  }

  @Test func searchesEveryWordInNameVersionAndLicense() {
    let license = License(
      name: "effect", version: "4.0.1", license: "MIT", sourceUrl: nil, notice: "Copyright")
    #expect(license.matches(""))
    #expect(license.matches("mit EFF"))
    #expect(license.matches("4.0"))
    #expect(!license.matches("effect Apache"))
    #expect(!license.matches("Copyright"))
  }

  @Test func refusesAListItCannotRead() {
    let entry = #"{"name":"a","version":null,"license":"MIT","notice":1}"#
    let list = #"{"schemaVersion":1,"notices":["text"],"entries":[\#(entry)]}"#
    #expect(License.read(Data(list.utf8)) == nil)
    let later = #"{"schemaVersion":2,"notices":[],"entries":[]}"#
    #expect(License.read(Data(later.utf8)) == nil)
  }
}
