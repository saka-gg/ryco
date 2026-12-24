import Foundation

/// Where and why a body did not decode, for the log: `lists.rows["abc"].kind: ...`.
/// Rows are named by their id, which finds them in the core; an index would not.
func describeUnreadable(_ error: any Error, in body: Data) -> String {
  let (path, reason): ([any CodingKey], String) =
    switch error {
    case DecodingError.keyNotFound(let key, let context): (context.codingPath + [key], "is missing")
    case DecodingError.valueNotFound(_, let context): (context.codingPath, "is null")
    case DecodingError.typeMismatch(_, let context), DecodingError.dataCorrupted(let context):
      (context.codingPath, context.debugDescription)
    default: ([], "\(error)")
    }
  var value: Any? = try? JSONSerialization.jsonObject(with: body)
  var place = ""
  for key in path {
    if let index = key.intValue {
      let items = value as? [Any]
      value = items.flatMap { $0.indices.contains(index) ? $0[index] : nil }
      let id = (value as? [String: Any])?["id"] as? String
      place += id.map { "[\($0.debugDescription)]" } ?? "[\(index)]"
    } else {
      value = (value as? [String: Any])?[key.stringValue]
      place += place.isEmpty ? key.stringValue : ".\(key.stringValue)"
    }
  }
  return place.isEmpty ? reason : "\(place): \(reason)"
}
