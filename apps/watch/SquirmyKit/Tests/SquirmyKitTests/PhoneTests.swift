import Foundation
import Testing
@testable import SquirmyKit

private let me = "http://music.local:4747|u1"

private func add(_ id: String = "a", account: String = me, at: Double?) -> PhoneCommand {
  PhoneCommand(accountKey: account, action: .download(kind: .album, id: id, title: id), sentAt: at)
}

private func drop(_ id: String = "a", account: String = me, at: Double?) -> PhoneCommand {
  PhoneCommand(accountKey: account, action: .removeDownload(kind: .album, id: id), sentAt: at)
}

@Suite("phone commands")
struct PhoneCommandTests {
  @Test func readsTheProtocolsMessages() {
    let message: [String: Any] = ["t": "download.add", "kind": "playlist", "id": "p1", "title": "Night Drive", "accountKey": me, "sentAt": 12.5]
    #expect(PhoneCommand(message: message) == PhoneCommand(accountKey: me, action: .download(kind: .playlist, id: "p1", title: "Night Drive"), sentAt: 12.5))
    #expect(PhoneCommand(message: ["t": "download.remove", "kind": "liked", "id": likedSongsId, "accountKey": me])?.action == .removeDownload(kind: .liked, id: likedSongsId))
    #expect(PhoneCommand(message: ["t": "signOut", "accountKey": me])?.action == .signOut)
  }

  @Test func leavesOutWhatIsIncompleteOrNotACommand() {
    #expect(PhoneCommand(message: ["t": "download.add", "kind": "album", "id": "a"]) == nil)
    #expect(PhoneCommand(message: ["t": "download.add", "kind": "artist", "id": "a", "accountKey": me]) == nil)
    #expect(PhoneCommand(message: ["t": "download.add", "kind": "album", "id": "", "accountKey": me]) == nil)
    #expect(PhoneCommand(message: ["t": "phone.context", "accountKey": me]) == nil)
  }

  @Test func takesEachSendingOnce() {
    var inbox = PhoneInbox()
    let first = inbox.accept(add(at: 10))
    // The queued copy of the message already delivered at once.
    let copy = inbox.accept(add(at: 10))
    let again = inbox.accept(add(at: 20))
    #expect(first && !copy && again)
  }

  @Test func retriesKeepTheirDeliveryIdentityAndCannotUndoSignOut() throws {
    let message: [String: Any] = ["t": "download.add", "kind": "album", "id": "a", "accountKey": me, "sentAt": 10, "deliveryId": "delivery-1"]
    let command = try #require(PhoneCommand(message: message))
    #expect(command.deliveryId == "delivery-1")
    var inbox = PhoneInbox()
    let signedOut = inbox.accept(PhoneCommand(accountKey: me, action: .signOut, sentAt: 20))
    #expect(signedOut)
    var restored = try JSONDecoder().decode(PhoneInbox.self, from: JSONEncoder().encode(inbox))
    let replay = restored.accept(command)
    let newDownload = restored.accept(add(at: 21))
    let otherAccount = restored.accept(add(account: "not-this-account", at: 10))
    #expect(!replay && newDownload && otherAccount)
  }

  @Test func neverLetsAnOlderRequestUndoANewerOne() {
    var inbox = PhoneInbox()
    let removal = inbox.accept(drop(at: 20))
    // The addition before it, arriving late from the queue.
    let late = inbox.accept(add(at: 10))
    let other = inbox.accept(add("b", at: 10))
    let signOut = inbox.accept(PhoneCommand(accountKey: me, action: .signOut, sentAt: 5))
    #expect(removal && !late && other && signOut)
    // Without a time there is nothing to compare: it is carried out.
    let untimed = inbox.accept(add(at: nil))
    #expect(untimed)
  }

  @Test func remembersAcrossLaunchesAndForgetsTheOldest() throws {
    var inbox = PhoneInbox()
    for n in 0...PhoneInbox.capacity { _ = inbox.accept(add("\(n)", at: Double(n + 1))) }
    var again = try JSONDecoder().decode(PhoneInbox.self, from: JSONEncoder().encode(inbox))
    let recent = again.accept(add("\(PhoneInbox.capacity)", at: Double(PhoneInbox.capacity + 1)))
    let forgotten = again.accept(add("0", at: 1))
    #expect(!recent && forgotten)
  }

  @Test func switchingAccountsCancelsOnlyTheOtherAccountsHeldDownloads() throws {
    var inbox = PhoneInbox()
    var other = add("a", account: "http://other|u2", at: 2)
    other.deliveryId = "other-delivery"
    let first = add("a", at: 1)
    let last = add("b", at: 3)
    for command in [first, other, last] where inbox.accept(command) { inbox.hold(command) }

    let downloads = inbox.downloadsForSignIn(accountKey: me)
    #expect(downloads.pending == [first, last])
    #expect(downloads.ignored == [other])

    // Only the first edit committed before the download manifest became unavailable.
    inbox.hold(drop("a", at: 1))
    var restored = try JSONDecoder().decode(PhoneInbox.self, from: JSONEncoder().encode(inbox))
    #expect(restored.waiting == [last])
    let retry = restored.downloadsForSignIn(accountKey: me)
    #expect(retry.pending == [last])
    #expect(retry.ignored.isEmpty)

    // Signing back in must not resurrect the cancelled download, even via a queued copy.
    let switched = restored.downloadsForSignIn(accountKey: other.accountKey)
    #expect(switched.pending.isEmpty)
    #expect(switched.ignored == [last])
    let duplicate = restored.accept(other)
    #expect(!duplicate)
    #expect(restored.waiting.isEmpty)
  }

  @Test func holdsDownloadsForASignInToTheirAccount() {
    var inbox = PhoneInbox()
    inbox.hold(add("a", at: 1))
    inbox.hold(add("b", at: 2))
    inbox.hold(add("c", account: "http://other|u2", at: 3))
    inbox.hold(drop("a", at: 4))
    #expect(inbox.waiting.count == 2)
    let downloads = inbox.downloadsForSignIn(accountKey: me)
    #expect(downloads.pending == [add("b", at: 2)])
    inbox.hold(drop("b", at: 4))
    #expect(inbox.waiting.isEmpty)
    inbox.hold(add("d", at: 5))
    inbox.hold(PhoneCommand(accountKey: me, action: .signOut, sentAt: 6))
    #expect(inbox.waiting.isEmpty)
  }
}

@Suite("phone pairing")
struct PhonePairingTests {
  @Test func rejectsOnlyAnUnexpectedPhoneAccountAndDiscardsItsNewToken() throws {
    let server = try #require(URL(string: "http://music.local:4747"))
    let expected = AuthResponse(user: User(id: "u1", username: "one"), token: "new-one")
    let other = AuthResponse(user: User(id: "u2", username: "two"), token: "new-two")
    var discarded: [String] = []
    let accepted = expected.checkedPairingSession(on: server, phoneAccountKey: me) { discarded.append($0) }
    let rejected = other.checkedPairingSession(on: server, phoneAccountKey: me) { discarded.append($0) }
    let manual = other.checkedPairingSession(on: server, phoneAccountKey: nil) { discarded.append($0) }
    #expect(accepted == expected)
    #expect(rejected == nil)
    #expect(manual == other)
    #expect(discarded == ["new-two"])
  }
}

@Suite("account key")
struct AccountKeyTests {
  /// The iPhone app writes `serverUrl|userId` with its server's address as it keeps it.
  @Test(arguments: [
    ("http://127.0.0.1:3415", "http://127.0.0.1:3415"),
    ("https://music.example.com/", "https://music.example.com"),
    ("HTTPS://Music.Example.com:8443", "https://music.example.com:8443"),
    // A server a reverse proxy serves under a path is a different server from its host's root.
    ("https://home.example.com/Squirmy/", "https://home.example.com/Squirmy"),
    ("http://[FD00::1]:4747", "http://[fd00::1]:4747"),
  ])
  func writesTheServersRootAsThePhoneDoes(address: String, root: String) throws {
    let url = try #require(URL(string: address))
    #expect(accountKey(serverURL: url, userId: "u1") == "\(root)|u1")
  }
}
