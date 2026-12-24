import CryptoKit
import Foundation

/// What an alert says once its sealed payload opened.
struct PushAlert: Equatable {
  /// What happened, in the words of the app's own alerts.
  let title: String
  /// The chat's title.
  let chatTitle: String
  let thread: AlertThread
  /// What the person is asked, when the machine sent an excerpt.
  let excerpt: Excerpt?
  /// When the machine sealed it, epoch ms.
  let sealedAt: Int64
  /// How many of the sending machine's chats need the person; nil from older machines.
  let badgeCount: Int64?

  struct Excerpt: Equatable {
    let line: String
    /// An approval whose line is the whole request.
    let isWholeApproval: Bool
    /// The excerpt as the app reads it: only its known keys, as JSON.
    let json: Data
  }

  func category(previewsAlways: Bool) -> String {
    switch thread.kind {
    case "approval":
      // iOS hides the text on a locked phone unless previews always show, and approving
      // unseen text is not a decision.
      previewsAlways && thread.requestId != nil && excerpt?.isWholeApproval == true
        ? AlertCategory.approval : AlertCategory.approvalReview
    case "input", "plan-ready": AlertCategory.answer
    default: AlertCategory.result
    }
  }

  /// The record the app reads for the chat (`AlertExcerptStore`), or nil without an excerpt.
  var excerptRecord: Data? {
    guard let excerpt, let value = try? JSONSerialization.jsonObject(with: excerpt.json) else {
      return nil
    }
    var record: [String: Any] = [
      "v": 1, "e": thread.environmentId, "th": thread.threadId, "k": thread.kind,
      "at": NSNumber(value: sealedAt), "x": value,
    ]
    record["tu"] = thread.turnId
    record["rq"] = thread.requestId
    return try? JSONSerialization.data(withJSONObject: record, options: .sortedKeys)
  }
}

/// Reads the `ryco` part of an APNs payload, opens its sealed blob and checks
/// it (`docs/push-alerts.md`):
///
/// ```json
/// { "ryco": { "v": 1, "e": "env_…", "q": 1793234112000, "n": "enr_…", "s": "<sealed>" } }
/// ```
///
/// Any failure answers nil, and the extension leaves the Hub's generic text.
/// From `apps/mobile/modules/ryco-push/extension/PushAlertOpener.swift`; the
/// approval's text and category are this app's own.
enum PushAlertOpener {
  /// A payload sealed longer ago than this is stale: the chat moved on.
  static let maxAgeMilliseconds: Int64 = 2 * 60 * 60 * 1000
  private static let maxTitleLength = 120
  /// `PUSH_ALERT_REQUEST_ID_MAX_LENGTH`; a longer id is left out.
  private static let maxRequestIdLength = 160
  /// `PUSH_ALERT_EXCERPT_MAX_BYTES`; a larger excerpt is not one a machine sends.
  private static let maxExcerptBytes = 1_024
  /// `PUSH_ALERT_LABEL_MAX_LENGTH`; a longer label is not one a machine sends.
  private static let maxLabelLength = 80

  /// `THREAD_ALERT_COPY` in `@ryco/client-runtime/state/settings`; `PushAlertTests` compares them.
  static let kindTitles = [
    "approval": "Needs approval",
    "input": "Needs your answer",
    "plan-ready": "Plan ready",
    "completed": "Finished",
    "failed": "Failed",
    "stopped": "Stopped",
  ]

  private struct Envelope {
    let environmentId: String
    let sequence: Int64
    /// The enrollment the Hub routed this to; absent from older Hubs.
    let enrollmentId: String?
    let sealed: Data
  }

  private static func envelope(_ userInfo: [AnyHashable: Any]) -> Envelope? {
    guard
      let ryco = userInfo["ryco"] as? [String: Any],
      exactInteger(ryco["v"]) == 1,
      let environmentId = nonEmptyString(ryco["e"]),
      let sequence = exactInteger(ryco["q"]),
      let sealedText = nonEmptyString(ryco["s"]), !sealedText.contains("="),
      let sealed = Data(base64URLEncoded: sealedText)
    else { return nil }
    let enrollmentId = nonEmptyString(ryco["n"])
    if ryco["n"] != nil, enrollmentId == nil { return nil }
    return Envelope(
      environmentId: environmentId, sequence: sequence, enrollmentId: enrollmentId, sealed: sealed)
  }

  static func alert(
    userInfo: [AnyHashable: Any], privateKey: Curve25519.KeyAgreement.PrivateKey,
    storedEnrollmentId: String?, now: Date
  ) -> PushAlert? {
    guard let envelope = envelope(userInfo) else { return nil }
    // The device's own enrollment, as the app recorded it, binds the blob; a
    // Hub naming another one is refused.
    if let stored = storedEnrollmentId, let routed = envelope.enrollmentId, stored != routed {
      return nil
    }
    guard
      let enrollmentId = storedEnrollmentId ?? envelope.enrollmentId,
      let plaintext = PushSealOpener.open(
        sealed: envelope.sealed,
        privateKey: privateKey,
        associatedData: PushSealOpener.associatedData(
          environmentId: envelope.environmentId, sequence: envelope.sequence,
          enrollmentId: enrollmentId)),
      let payload = (try? JSONSerialization.jsonObject(with: plaintext)) as? [String: Any],
      exactInteger(payload["v"]) == 1,
      let kind = payload["k"] as? String,
      let title = kindTitles[kind],
      let chatTitle = payload["t"] as? String,
      payload["e"] as? String == envelope.environmentId,
      exactInteger(payload["q"]) == envelope.sequence,
      let threadId = nonEmptyString(payload["th"]),
      let sealedAt = exactInteger(payload["at"])
    else { return nil }
    let nowMilliseconds = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
    guard nowMilliseconds - sealedAt <= maxAgeMilliseconds else { return nil }

    return PushAlert(
      title: title,
      chatTitle: String(chatTitle.prefix(maxTitleLength)),
      thread: AlertThread(
        environmentId: envelope.environmentId, threadId: threadId, kind: kind,
        turnId: nonEmptyString(payload["tu"]),
        requestId: kind == "approval"
          ? nonEmptyString(payload["rq"]).flatMap { $0.count <= maxRequestIdLength ? $0 : nil }
          : nil),
      excerpt: excerpt(kind: kind, value: payload["x"]),
      sealedAt: sealedAt,
      badgeCount: exactInteger(payload["b"]))
  }

  /// An approval's or question's excerpt (`x`), or an input alert's fixed label ("Login required
  /// in browser"), checked key by key; anything else is ignored, and the alert shows without it.
  static func excerpt(kind: String, value: Any?) -> PushAlert.Excerpt? {
    guard let value = value as? [String: Any] else { return nil }
    let line: String
    var isWholeApproval = false
    let clean: [String: Any]
    if kind == "approval", let approval = value["a"] as? [String: Any] {
      guard let requestKind = approval["k"] as? String,
        let fields = strings(approval, ["k", "d", "r"]),
        let summary = ApprovalAlertText.summary(kind: requestKind, detail: fields["d"])
      else { return nil }
      let whole = ApprovalAlertText.whole(
        kind: requestKind, detail: fields["d"], reason: fields["r"])
      line = whole ?? summary
      isWholeApproval = whole != nil
      clean = ["a": fields]
    } else if kind == "input", let input = value["u"] as? [String: Any] {
      guard let question = question(input) else { return nil }
      line = question.line
      clean = ["u": question.fields]
    } else if kind == "input", let labelled = value["l"] as? [String: Any] {
      guard let label = labelled["t"] as? String,
        !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        label.count <= maxLabelLength
      else { return nil }
      line = label
      clean = ["l": ["t": label]]
    } else {
      return nil
    }
    guard let json = try? JSONSerialization.data(withJSONObject: clean, options: .sortedKeys),
      json.count <= maxExcerptBytes * 2
    else { return nil }
    return PushAlert.Excerpt(line: line, isWholeApproval: isWholeApproval, json: json)
  }

  /// The known keys of a request's questions, and the first question's text.
  private static func question(_ input: [String: Any]) -> (line: String, fields: [String: Any])? {
    guard let asked = input["qs"] as? [[String: Any]], !asked.isEmpty,
      nonEmptyString(input["rq"]) != nil, input["ev"] == nil || nonEmptyString(input["ev"]) != nil,
      var fields: [String: Any] = strings(input, ["rq", "ev"]), let isCut = flag(input["c"])
    else { return nil }
    var questions: [[String: Any]] = []
    var line: String?
    for item in asked {
      guard nonEmptyString(item["id"]) != nil, let text = item["q"] as? String,
        var question: [String: Any] = strings(item, ["id", "q", "h"]),
        let multiple = flag(item["m"])
      else { return nil }
      if let options = item["o"] {
        guard let labels = options as? [String] else { return nil }
        question["o"] = labels
      }
      if multiple { question["m"] = true }
      questions.append(question)
      line = line ?? text
    }
    fields["qs"] = questions
    if isCut { fields["c"] = true }
    return line.map { ($0, fields) }
  }

  /// The values of `keys` that are there; nil when one is no text.
  private static func strings(_ object: [String: Any], _ keys: [String]) -> [String: String]? {
    var found: [String: String] = [:]
    for key in keys {
      guard let value = object[key] else { continue }
      guard let text = value as? String else { return nil }
      found[key] = text
    }
    return found
  }

  /// A key that is true or not there; nil for anything else.
  private static func flag(_ value: Any?) -> Bool? {
    guard let value else { return false }
    return value as? Bool == true ? true : nil
  }

  /// Every machine's last known count with the reporting one's replaced, and their sum.
  static func badge(
    counts: [String: Int64], environmentId: String, count: Int64
  ) -> (counts: [String: Int64], total: Int64) {
    var next = counts
    next[environmentId] = count
    return (next, next.values.reduce(0) { $0 + max(0, $1) })
  }

  private static func nonEmptyString(_ value: Any?) -> String? {
    guard let text = value as? String, !text.isEmpty else { return nil }
    return text
  }

  /// A JSON integer, never a boolean or a fraction.
  private static func exactInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
      return nil
    }
    let integer = number.int64Value
    guard Double(integer) == number.doubleValue, integer >= 0 else { return nil }
    return integer
  }
}
