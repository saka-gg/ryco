import Foundation

/// Where a link in markdown leads. The app decides what following it does.
public enum MarkdownLink: Hashable, Sendable {
  /// A web, mail or phone address.
  case url(URL)
  /// A file, usually in the workspace: the path as written, absolute or relative.
  case file(path: String, line: Int? = nil, column: Int? = nil)

  /// Reads a link's destination; nil for one that leads nowhere, such as `#heading`.
  public init?(destination: String) {
    var text = destination.trimmingCharacters(in: .whitespaces)
    if text.hasPrefix("<"), text.hasSuffix(">") { text = String(text.dropFirst().dropLast()) }
    let scheme = Self.scheme(of: text)
    switch scheme {
    case "http", "https":
      guard let url = URL(string: text), url.host() != nil else { return nil }
      self = .url(url)
      return
    case "mailto", "tel":
      guard let url = URL(string: text) else { return nil }
      self = .url(url)
      return
    case "file":
      guard let components = URLComponents(string: text) else { return nil }
      text = components.percentEncodedPath
      // "/C:/x" is how a file URL writes a Windows path.
      if Self.isWindowsPath(text.dropFirst()) { text.removeFirst() }
      if let fragment = components.percentEncodedFragment { text += "#" + fragment }
    default: break
    }
    guard let file = Self.file(text) else { return nil }
    self = file
  }

  private static func scheme(of text: String) -> String? {
    guard let colon = text.firstIndex(of: ":") else { return nil }
    let name = text[..<colon]
    guard name.count > 1, name.allSatisfy({ $0.isASCII && $0.isLetter }) else { return nil }
    return name.lowercased()
  }

  private static func file(_ text: String) -> MarkdownLink? {
    let hash = text.firstIndex(of: "#") ?? text.endIndex
    let search = text[..<hash].firstIndex(of: "?") ?? hash
    var path = decoded(text[..<search])
    var position = splitPosition(&path)
    if position == nil {
      // "#L12" and "#L12C3", as GitHub links write a line.
      let fragment = decoded(text[hash...]).lowercased()
      if fragment.hasPrefix("#l") {
        let numbers = fragment.dropFirst(2).split(
          separator: "c", omittingEmptySubsequences: false
        ).map { number($0) }
        if (1...2).contains(numbers.count), let line = numbers[0], numbers.last! != nil {
          position = (line, numbers.count == 2 ? numbers[1] : nil)
        }
      }
    }
    guard isFilePath(path, hasPosition: (position?.line ?? 0) > 0) else { return nil }
    return .file(
      path: path, line: position.flatMap { $0.line > 0 ? $0.line : nil },
      column: position?.column.flatMap { $0 > 0 ? $0 : nil })
  }

  /// Cuts ":12" or ":12:3" off the end of `path`.
  private static func splitPosition(_ path: inout String) -> (line: Int, column: Int?)? {
    var numbers: [Int] = []
    var rest = path[...]
    while numbers.count < 2, let colon = rest.lastIndex(of: ":"),
      let value = number(rest[rest.index(after: colon)...])
    {
      numbers.insert(value, at: 0)
      rest = rest[..<colon]
    }
    guard let line = numbers.first else { return nil }
    path = String(rest)
    return (line, numbers.count == 2 ? numbers[1] : nil)
  }

  private static func number(_ text: some StringProtocol) -> Int? {
    text.allSatisfy { $0.isASCII && $0.isNumber } ? Int(text) : nil
  }

  private static func decoded(_ text: some StringProtocol) -> String {
    let text = text.trimmingCharacters(in: .whitespaces)
    return text.removingPercentEncoding ?? text
  }

  private static let fileRoots = [
    "/Users/", "/home/", "/tmp/", "/var/", "/etc/", "/opt/", "/mnt/", "/Volumes/", "/private/",
    "/root/",
  ]

  private static func isFilePath(_ path: String, hasPosition: Bool) -> Bool {
    if isWindowsPath(path) || path.hasPrefix("\\\\") { return true }
    if ["~/", "./", "../"].contains(where: path.hasPrefix) { return true }
    if path.hasPrefix("/") {
      if hasPosition || fileRoots.contains(where: path.hasPrefix) { return true }
      return hasExtension(path.split(separator: "/").last ?? "")
    }
    if FileIcon.isKnownName(path) { return true }
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(isNameCharacter) }) else { return false }
    return parts.count > 1 || (parts.count == 1 && !path.hasPrefix(".") && hasExtension(parts[0]))
  }

  private static func isWindowsPath(_ path: some StringProtocol) -> Bool {
    let start = path.prefix(3)
    guard start.count == 3, let letter = start.first, letter.isASCII, letter.isLetter else {
      return false
    }
    return start.hasSuffix(":\\") || start.hasSuffix(":/")
  }

  private static func hasExtension(_ name: some StringProtocol) -> Bool {
    guard let dot = name.lastIndex(of: ".") else { return false }
    let ending = name[name.index(after: dot)...]
    return !ending.isEmpty && ending.allSatisfy { isNameCharacter($0) }
  }

  private static func isNameCharacter(_ character: Character) -> Bool {
    character.isASCII && (character.isLetter || character.isNumber || "._-".contains(character))
  }
}

extension MarkdownLink {
  /// What a file link shows: the file's name with the line it points at.
  static func label(path: String, line: Int?, column: Int?) -> String {
    [fileName(path), line.map(String.init), column.map(String.init)]
      .compactMap { $0 }.joined(separator: ":")
  }

  static func fileName(_ path: String) -> String {
    path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
  }

  /// The address or path as an image's source is written, for whoever resolves it.
  public var source: String {
    switch self {
    case .url(let url): url.absoluteString
    // The path is decoded here and will be again there.
    case .file(let path, _, _):
      path.replacing("%", with: "%25").replacing("?", with: "%3F").replacing("#", with: "%23")
    }
  }

  /// The address or path, to copy.
  var text: String {
    switch self {
    case .url(let url): url.absoluteString
    case .file(let path, let line, let column):
      [path, line.map(String.init), column.map(String.init)].compactMap { $0 }
        .joined(separator: ":")
    }
  }
}
