import Foundation
import Testing

@testable import RycoMarkdown

struct MarkdownLinkTests {
  @Test(arguments: [
    "https://example.com/a", "HTTP://example.com", "mailto:a@example.com", "tel:+123",
  ])
  func readsAddresses(_ destination: String) throws {
    #expect(MarkdownLink(destination: destination) == .url(try #require(URL(string: destination))))
  }

  @Test(arguments: [
    ("src/App.tsx", "src/App.tsx", nil, nil),
    ("src/App.tsx:12", "src/App.tsx", 12, nil),
    ("src/App.tsx:12:4", "src/App.tsx", 12, 4),
    ("src/App.tsx#L12", "src/App.tsx", 12, nil),
    ("src/App.tsx#L12C3", "src/App.tsx", 12, 3),
    ("package.json", "package.json", nil, nil),
    ("Dockerfile", "Dockerfile", nil, nil),
    ("/Users/me/my%20file", "/Users/me/my file", nil, nil),
    ("</home/me/a b.txt>", "/home/me/a b.txt", nil, nil),
    ("/srv/tool:3", "/srv/tool", 3, nil),
    ("./script", "./script", nil, nil),
    ("~/notes", "~/notes", nil, nil),
    ("C:\\repo\\main.rs:7", "C:\\repo\\main.rs", 7, nil),
    ("file:///Users/me/a.swift#L3", "/Users/me/a.swift", 3, nil),
    ("file:///C:/repo/main.rs", "C:/repo/main.rs", nil, nil),
    ("docs/a.md?plain=1", "docs/a.md", nil, nil),
  ] as [(String, String, Int?, Int?)])
  func readsFiles(_ destination: String, path: String, line: Int?, column: Int?) {
    #expect(
      MarkdownLink(destination: destination) == .file(path: path, line: line, column: column))
  }

  @Test(arguments: ["./docs/a%20b.png", "./100%25.png", "./a%23b%3Fc.png", "/abs/shot.png"])
  func namesAnImagesSourceSoThatItReadsTheSame(_ destination: String) throws {
    let link = try #require(MarkdownLink(destination: destination))
    #expect(MarkdownLink(destination: link.source) == link)
  }

  @Test(arguments: ["#heading", "", "/about", "javascript:alert(1)", "word", "two words"])
  func leadsNowhere(_ destination: String) {
    #expect(MarkdownLink(destination: destination) == nil)
  }

  @Test(arguments: [
    ("tsconfig.build.json", "tsconfig"), ("a.mdx.tsx", "markdown"), ("a.TSX", "react"),
    ("AGENTS.md", "agents"), ("notes.md", "markdown"), ("LICENSE", "default"),
  ])
  func picksAnIcon(_ file: String, icon: String) {
    #expect(FileIcon.name(for: file) == icon)
  }
}
