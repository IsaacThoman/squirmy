import Foundation
import XCTest

/**
 * The test server named by `TEST_RUNNER_SQUIRMY_SERVER`, read over its API with the test
 * account. Tests find albums, artists and songs by name through it, because ids change every
 * time a demo server is seeded.
 */
struct TestServer {
  let base: String
  let username: String
  let password: String

  /// The same server as another account.
  func signedIn(as username: String, _ password: String) -> TestServer {
    TestServer(base: base, username: username, password: password)
  }

  /// The server and account the test runner was given; nil when they were not.
  static var configured: TestServer? {
    let environment = ProcessInfo.processInfo.environment
    guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else { return nil }
    return TestServer(base: server.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/v1", username: username, password: password)
  }

  /// A session token for the test account (the server allows 20 password sign-ins a minute: keep one per test).
  func token() throws -> String {
    let login = try send("/auth/login", ["username": username, "password": password], token: nil)
    return try XCTUnwrap(login["token"] as? String, "no token")
  }

  /// The id of the album with this title anywhere on the server, hearted or not.
  func albumId(titled title: String, token: String? = nil) throws -> String {
    try find("albums", "title", title, token: token)
  }

  /// The id of the artist with this name.
  func artistId(named name: String, token: String? = nil) throws -> String {
    try find("artists", "name", name, token: token)
  }

  /// The id of the song with this title.
  func songId(titled title: String, token: String? = nil) throws -> String {
    try find("tracks", "title", title, token: token)
  }

  /// The library's album with the most songs, so a queue outlasts a test (the demo songs are short).
  func longestAlbum(token: String? = nil) throws -> String {
    let page = try send("/library/albums?limit=50", nil, token: token ?? self.token())
    let albums = try XCTUnwrap(page["items"] as? [[String: Any]])
    let album = albums.max { ($0["trackCount"] as? Int ?? 0) < ($1["trackCount"] as? Int ?? 0) }
    return try XCTUnwrap(album?["id"] as? String, "no albums")
  }

  private func find(_ kind: String, _ field: String, _ value: String, token: String?) throws -> String {
    let query = value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? value
    let results = try send("/search?q=\(query)&limit=10&scope=server", nil, token: token ?? self.token())
    let items = (results["library"] as? [String: Any])?[kind] as? [[String: Any]] ?? []
    let match = items.first { ($0[field] as? String)?.localizedCaseInsensitiveCompare(value) == .orderedSame } ?? items.first
    return try XCTUnwrap(match?["id"] as? String, "no \(kind) named \(value)")
  }

  /// POSTs `body` as JSON, or GETs when it is nil (or uses `method`), and decodes the JSON answer.
  @discardableResult
  func send(_ path: String, _ body: [String: Any]?, method: String? = nil, token: String?) throws -> [String: Any] {
    var request = URLRequest(url: try XCTUnwrap(URL(string: base + path)))
    request.timeoutInterval = 15
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    if let method { request.httpMethod = method }
    let answer = Answer()
    URLSession.shared.dataTask(with: request) { data, _, error in
      answer.set(data.map { .success($0) } ?? .failure(error ?? URLError(.badServerResponse)))
    }.resume()
    let deadline = Date().addingTimeInterval(20)
    while answer.value == nil, Date() < deadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    }
    let data = try XCTUnwrap(answer.value, "\(path) never answered").get()
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any], String(decoding: data, as: UTF8.self))
  }
}

/// A request's result, handed from URLSession's queue to the test's.
private final class Answer: @unchecked Sendable {
  private let lock = NSLock()
  private var result: Result<Data, Error>?

  var value: Result<Data, Error>? { lock.withLock { result } }
  func set(_ value: Result<Data, Error>) { lock.withLock { result = value } }
}
