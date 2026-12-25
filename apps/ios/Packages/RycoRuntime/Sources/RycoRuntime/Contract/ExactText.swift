import Foundation

/// Compares text by its bytes, as the core does. Two `String`s are equal when they only look
/// the same: "é" written in one code point or two. Compared like that, an id would name two
/// rows, and a title the core sent anew would not be shown.
///
/// The generated types and `RowID` compare with it. A type of your own that holds text from the
/// core should too, where a view or a list depends on whether it changed.
public enum ExactText {
  public static func equal(_ left: String, _ right: String) -> Bool {
    var (left, right) = (left, right)
    return left.withUTF8 { left in
      right.withUTF8 { right in
        left.count == right.count
          && (left.isEmpty || memcmp(left.baseAddress!, right.baseAddress!, left.count) == 0)
      }
    }
  }

  static func equal<Value: ExactlyComparable>(_ left: Value, _ right: Value) -> Bool {
    Value.isExactly(left, right)
  }
}

/// Text, or something the contract puts in one collection with it.
protocol ExactlyComparable {
  static func isExactly(_ left: Self, _ right: Self) -> Bool
}

extension String: ExactlyComparable {
  static func isExactly(_ left: String, _ right: String) -> Bool { ExactText.equal(left, right) }
}

extension Int: ExactlyComparable {
  static func isExactly(_ left: Int, _ right: Int) -> Bool { left == right }
}

extension Optional: ExactlyComparable where Wrapped: ExactlyComparable {
  static func isExactly(_ left: Wrapped?, _ right: Wrapped?) -> Bool {
    switch (left, right) {
    case (nil, nil): true
    case (let left?, let right?): Wrapped.isExactly(left, right)
    default: false
    }
  }
}

extension Array: ExactlyComparable where Element: ExactlyComparable {
  static func isExactly(_ left: [Element], _ right: [Element]) -> Bool {
    left.elementsEqual(right, by: Element.isExactly)
  }
}

extension Dictionary: ExactlyComparable where Key == String, Value: ExactlyComparable {
  static func isExactly(_ left: [Key: Value], _ right: [Key: Value]) -> Bool {
    left.count == right.count
      && left.allSatisfy { key, value in
        // The key as it is spelled there, not only one that looks the same.
        guard let index = right.index(forKey: key) else { return false }
        return ExactText.equal(right[index].key, key) && Value.isExactly(right[index].value, value)
      }
  }
}

extension JSONValue: ExactlyComparable {
  static func isExactly(_ left: JSONValue, _ right: JSONValue) -> Bool { left == right }
}
