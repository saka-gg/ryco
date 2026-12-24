import Foundation

/// The chat a notification is about, as its `userInfo`. The app's own alerts and the ones push
/// brings carry it alike, and nothing else.
public struct AlertThread: Equatable, Sendable {
  public var environmentId: String
  public var threadId: String
  /// A `PushAlertKind`.
  public var kind: String
  /// The turn it is about.
  public var turnId: String?
  /// The approval it asks for: Approve and Deny answer this one only.
  public var requestId: String?

  public init(
    environmentId: String, threadId: String, kind: String, turnId: String?, requestId: String?
  ) {
    self.environmentId = environmentId
    self.threadId = threadId
    self.kind = kind
    self.turnId = turnId
    self.requestId = requestId
  }

  /// Nil for a notification that names no chat: one the extension could not open.
  public init?(userInfo: [AnyHashable: Any]) {
    guard let environmentId = userInfo["environmentId"] as? String,
      let threadId = userInfo["threadId"] as? String, let kind = userInfo["kind"] as? String
    else { return nil }
    self.init(
      environmentId: environmentId, threadId: threadId, kind: kind,
      turnId: userInfo["turnId"] as? String, requestId: userInfo["requestId"] as? String)
  }

  public var userInfo: [String: String] {
    var userInfo = ["environmentId": environmentId, "threadId": threadId, "kind": kind]
    userInfo["turnId"] = turnId
    userInfo["requestId"] = requestId
    return userInfo
  }

  /// Alerts stack per chat.
  public var stack: String { "\(environmentId)/\(threadId)" }
}

/// The categories the app registers, by the ids of
/// `packages/mobile-core/src/features/notifications/model/notificationActions.ts`.
public enum AlertCategory {
  /// Approve and Deny: for an alert that shows all of what it asks.
  public static let approval = "ryco.approval"
  /// Open and Deny: for one that does not.
  public static let approvalReview = "ryco.approval.review"
  public static let answer = "ryco.answer"
  public static let result = "ryco.result"
}

/// The words of an approval alert. `approvalAlert.ts` has the rules and the reasons; both are held
/// to `approvalAlert.vectors.json`.
enum ApprovalAlertText {
  static let kindLabels = [
    "command": "Run command",
    "file-read": "Read file",
    "file-change": "Change file",
  ]
  private static let detailLimit = 180
  private static let maxLength = 200
  private static let maxLines = 4

  /// The text that shows the whole request, or nil when no alert can.
  static func whole(kind: String, detail: String?, reason: String?) -> String? {
    guard let label = kindLabels[kind], let detail else { return nil }
    let shown = trimmed(detail)
    guard !shown.isEmpty, !isCut(detail), !isCut(shown), !shown.hasSuffix("…") else { return nil }
    var text = "\(label): \(shown)"
    let why = trimmed(reason ?? "")
    if !why.isEmpty, why != shown {
      guard !why.hasSuffix("…") else { return nil }
      text += "\nReason: \(why)"
    }
    // By scalars: Swift counts a carriage return and a line feed as one character.
    let lines = text.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false)
    guard text.utf16.count <= maxLength, lines.count <= maxLines,
      !lines.joined().contains(where: isDeceptive)
    else { return nil }
    return text
  }

  /// The start of the request, for an alert that offers no Approve.
  static func summary(kind: String, detail: String?) -> String? {
    guard let label = kindLabels[kind] else { return nil }
    let shown = trimmed(detail ?? "")
    return shown.isEmpty ? label : "\(label): \(shown)"
  }

  private static func trimmed(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func isCut(_ detail: String) -> Bool {
    detail.utf16.count == detailLimit && detail.hasSuffix("...")
  }

  /// Text that shows nothing, or changes how the text around it reads.
  private static func isDeceptive(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .control, .format, .lineSeparator, .paragraphSeparator, .privateUse, .surrogate,
      .unassigned:
      true
    case .spaceSeparator: scalar != " "
    // U+2800 is a braille letter without a dot.
    default: scalar.properties.isDefaultIgnorableCodePoint || scalar == "\u{2800}"
    }
  }
}
