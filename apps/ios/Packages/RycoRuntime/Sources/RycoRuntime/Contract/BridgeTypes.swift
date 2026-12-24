import Foundation

/// What the types in `Contract/Generated` conform to.

/// A subscription's parameters, and through them the shape of what it shows.
public protocol BridgeTopic: Encodable, Equatable, Sendable {
  associatedtype State: Decodable, Equatable, Sendable
  associatedtype Lists: TopicLists
  static var name: String { get }
}

/// A topic's keyed lists, changed in place so only rows that changed redraw.
@MainActor public protocol TopicLists: AnyObject, Sendable {
  associatedtype Snapshot: Decodable, Sendable
  associatedtype Delta: Decodable, Sendable
  init()
  func replace(with snapshot: Snapshot) throws(ListDeltaError)
  func apply(_ delta: Delta) throws(ListDeltaError)
}

/// A command's payload, and through it its result and the failures it declares.
public protocol BridgeCommand: Encodable, Sendable {
  associatedtype Result: Decodable, Sendable
  associatedtype Failure: CommandFailureCode
  static var name: String { get }
}

public protocol CommandFailureCode: RawRepresentable, Equatable, Sendable where RawValue == String {}

/// For a command that declares no failure of its own.
public enum NoFailure: String, CommandFailureCode {
  case none
}

public struct EmptyResult: Codable, Hashable, Sendable {
  public init() {}
}

/// Why a command did not answer with a result.
public enum CommandError<Failure: CommandFailureCode>: Error, Equatable {
  /// A failure the command's contract names. `message` may be shown.
  case failed(Failure, message: String)
  case cancelled
  /// The core restarted, or never started, before it could answer.
  case notRunning
  /// A bug on either side. `message` may be shown; the details are in the log.
  case unexpected(message: String)

  public var message: String {
    switch self {
    case .failed(_, let message), .unexpected(let message): message
    case .cancelled: "Cancelled."
    case .notRunning: "Ryco is restarting. Try again."
    }
  }
}

/// Why a topic or a command failed.
public struct BridgeError: Codable, Equatable, Sendable {
  public let code: String
  /// A sentence that may be shown.
  public let message: String
  /// For whoever looks for the bug, when it is on this side of the bridge.
  public let detail: String?

  public init(code: String, message: String, detail: String? = nil) {
    self.code = code
    self.message = message
    self.detail = detail
  }
}

/// A question the core asks of a platform service.
public protocol HostServiceCall: Decodable, Sendable {
  associatedtype Result: Encodable, Sendable
  static var name: String { get }
}

/// Something the app tells the core without being asked.
public protocol HostSignal: Encodable, Equatable, Sendable {
  static var name: String { get }
}

/// A value the contract does not describe further.
public enum JSONValue: Codable, Hashable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public static func == (left: JSONValue, right: JSONValue) -> Bool {
    switch (left, right) {
    case (.null, .null): true
    case (.bool(let left), .bool(let right)): left == right
    case (.number(let left), .number(let right)): left == right
    case (.string(let left), .string(let right)): ExactText.equal(left, right)
    case (.array(let left), .array(let right)): left == right
    case (.object(let left), .object(let right)): ExactText.equal(left, right)
    default: false
    }
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([JSONValue].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }
}
