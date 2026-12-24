import Foundation

/// The bundled grammars, loaded when a language is first used. Confined to the highlighter's queue.
final class GrammarLibrary {
  private struct Index: Decodable {
    /// The grammars each language needs, its own last.
    let languages: [String: [String]]
    let themes: [String: CodeTheme.Source]
  }

  private let directory: URL
  private let index: Index
  private let themes: Grammar.Themes
  private var files: [String: RawGrammar] = [:]
  private var grammars: [String: Grammar] = [:]

  init() {
    directory = Bundle.module.url(forResource: "Grammars", withExtension: nil)!
    let data = try! Data(contentsOf: directory.appending(path: "index.json"))
    index = try! JSONDecoder().decode(Index.self, from: data)
    themes = Grammar.Themes(
      light: CodeTheme(index.themes["light"]!), dark: CodeTheme(index.themes["dark"]!))
  }

  var languages: [String] { index.languages.keys.sorted() }

  /// The language a code block's label means, or nil when no grammar knows it.
  static func language(_ label: String) -> String {
    let name = label.lowercased()
    return aliases[name] ?? name
  }

  /// Nil for a language without a grammar: its code stays plain.
  func grammar(_ label: String) -> Grammar? {
    let language = Self.language(label)
    if let grammar = grammars[language] { return grammar }
    guard let names = index.languages[language], let own = names.last, let root = file(own) else {
      return nil
    }
    let grammar = Grammar(root, included: names.dropLast().compactMap(file), themes: themes)
    grammars[language] = grammar
    return grammar
  }

  private func file(_ name: String) -> RawGrammar? {
    if let file = files[name] { return file }
    guard let packed = try? Data(contentsOf: directory.appending(path: "\(name).z")),
      let json = try? (packed as NSData).decompressed(using: .zlib) as Data
    else { return nil }
    let file = RawGrammar(json: json)
    files[name] = file
    return file
  }

  /// The names the Expo app's highlighter understands, and the ones Shiki's grammars declare.
  private static let aliases = [
    "js": "javascript", "mjs": "javascript", "cjs": "javascript", "node": "javascript",
    "ts": "typescript", "mts": "typescript", "cts": "typescript", "py": "python", "rb": "ruby",
    "rs": "rust", "sh": "bash", "zsh": "bash", "shell": "shellscript", "console": "shellscript",
    "yml": "yaml", "md": "markdown", "c++": "cpp", "c#": "csharp", "cs": "csharp",
    "dockerfile": "docker", "vim": "viml", "objc": "objective-c", "objectivec": "objective-c",
    "obj-c": "objective-c", "ps1": "powershell", "pwsh": "powershell", "hs": "haskell",
    "ex": "elixir", "exs": "elixir", "erl": "erlang", "clj": "clojure", "ml": "ocaml",
    "fs": "fsharp", "f#": "fsharp", "tf": "hcl", "terraform": "hcl", "make": "makefile",
    "gql": "graphql", "kt": "kotlin", "regexp": "regex", "svg": "xml", "golang": "go",
  ]
}
