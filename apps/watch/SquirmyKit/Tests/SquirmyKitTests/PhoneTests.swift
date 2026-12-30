import Foundation
import Testing
@testable import SquirmyKit

private let me = "http://music.local:4747|u1"
private let otherAccount = "http://other|u2"

private func add(_ id: String = "a", account: String = me, at: Double?, deliveryId: String? = nil) -> PhoneCommand {
  PhoneCommand(accountKey: account, action: .download(kind: .album, id: id, title: id), sentAt: at, deliveryId: deliveryId)
}

private func drop(_ id: String = "a", account: String = me, at: Double?, deliveryId: String? = nil) -> PhoneCommand {
  PhoneCommand(accountKey: account, action: .removeDownload(kind: .album, id: id), sentAt: at, deliveryId: deliveryId)
}

private func signOutCommand(account: String = me, at: Double?, deliveryId: String? = nil) -> PhoneCommand {
  PhoneCommand(accountKey: account, action: .signOut, sentAt: at, deliveryId: deliveryId)
}

private func roundTrip(_ inbox: PhoneInbox) throws -> PhoneInbox {
  try JSONDecoder().decode(PhoneInbox.self, from: JSONEncoder().encode(inbox))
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

  @Test func preservesIgnoredReceiptAcrossTerminationAndAccountSwitchBack() throws {
    var inbox = PhoneInbox()
    let downloadForA = add("a", account: me, at: 10, deliveryId: "delivery-a")

    // Held while signed out.
    #expect(inbox.receiveSignedOut(downloadForA) == .held)
    #expect(inbox.waiting == [downloadForA])
    #expect(inbox.outcome(for: downloadForA) == .held)
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .held)])

    // Signing into B discards A's held download before WCSession activates.
    let switchedToB = inbox.downloadsForSignIn(accountKey: otherAccount)
    #expect(switchedToB.pending.isEmpty)
    #expect(switchedToB.ignored == [downloadForA])
    #expect(inbox.waiting.isEmpty)
    #expect(inbox.outcome(for: downloadForA) == .ignored)
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])

    // Process terminates before WCSession activates: both outcome and unsent receipt survive reload.
    var restored = try roundTrip(inbox)
    #expect(restored.waiting.isEmpty)
    #expect(restored.outcome(for: downloadForA) == .ignored)
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])

    // Switching back to A and receiving a queued duplicate must replay ignored without executing.
    let switchedBackToA = restored.downloadsForSignIn(accountKey: me)
    #expect(switchedBackToA.pending.isEmpty)
    #expect(restored.prepareSignedIn(downloadForA, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])

    // Once handed to an activated WCSession, unsent receipts clear while the outcome stays durable.
    restored.markReceiptsSent(restored.unsentReceipts)
    #expect(restored.unsentReceipts.isEmpty)
    var relaunched = try roundTrip(restored)
    #expect(relaunched.unsentReceipts.isEmpty)
    #expect(relaunched.outcome(for: downloadForA) == .ignored)

    // Subsequent retries across A, B, and signed-out replay ignored without re-execution.
    #expect(relaunched.prepareSignedIn(downloadForA, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(relaunched.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])
    relaunched.markReceiptsSent(relaunched.unsentReceipts)
    #expect(relaunched.prepareSignedIn(downloadForA, accountKey: otherAccount, allowsSignOut: true) == .handled(.ignored))
    #expect(relaunched.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])
    relaunched.markReceiptsSent(relaunched.unsentReceipts)
    #expect(relaunched.receiveSignedOut(downloadForA) == .ignored)
    #expect(relaunched.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-a", result: .ignored)])
    #expect(relaunched.waiting.isEmpty)
  }

  @Test func neverFlipsAcceptedOutcomeAcrossAccountSwitchesOrSignOut() throws {
    var inbox = PhoneInbox()
    let download = add("a", account: me, at: 10, deliveryId: "delivery-accepted")
    #expect(inbox.prepareSignedIn(download, accountKey: me, allowsSignOut: true) == .execute)
    inbox.completeSignedIn(download)
    #expect(inbox.outcome(for: download) == .accepted)
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-accepted", result: .accepted)])
    inbox.markReceiptsSent(inbox.unsentReceipts)

    var restored = try roundTrip(inbox)
    // Duplicate on same account replays accepted without re-execution.
    #expect(restored.prepareSignedIn(download, accountKey: me, allowsSignOut: true) == .handled(.accepted))
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-accepted", result: .accepted)])
    restored.markReceiptsSent(restored.unsentReceipts)

    // Duplicate after switching to another account still replays accepted (never flips to ignored).
    #expect(restored.prepareSignedIn(download, accountKey: otherAccount, allowsSignOut: true) == .handled(.accepted))
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-accepted", result: .accepted)])
    restored.markReceiptsSent(restored.unsentReceipts)

    // Duplicate while signed out still replays accepted (never re-holds or flips to ignored).
    #expect(restored.receiveSignedOut(download) == .accepted)
    #expect(restored.waiting.isEmpty)
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "delivery-accepted", result: .accepted)])
  }

  @Test func handlesSignOutOutcomesAndNeverPromotesStaleOrDeclinedCommands() throws {
    var inbox = PhoneInbox()

    // Sign-out declined for password/pairing sign-in records ignored and replays ignored even if later via phone.
    let declinedSignOut = signOutCommand(account: me, at: 10, deliveryId: "signout-declined")
    #expect(inbox.prepareSignedIn(declinedSignOut, accountKey: me, allowsSignOut: false) == .handled(.ignored))
    #expect(inbox.outcome(for: declinedSignOut) == .ignored)
    inbox.markReceiptsSent(inbox.unsentReceipts)
    #expect(inbox.prepareSignedIn(declinedSignOut, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "signout-declined", result: .ignored)])
    inbox.markReceiptsSent(inbox.unsentReceipts)

    // Accepted sign-out replays accepted while signed out, on another account, or with allowsSignOut false.
    let acceptedSignOut = signOutCommand(account: me, at: 20, deliveryId: "signout-accepted")
    #expect(inbox.prepareSignedIn(acceptedSignOut, accountKey: me, allowsSignOut: true) == .execute)
    inbox.completeSignedIn(acceptedSignOut)
    inbox.markReceiptsSent(inbox.unsentReceipts)
    #expect(inbox.receiveSignedOut(acceptedSignOut) == .accepted)
    inbox.markReceiptsSent(inbox.unsentReceipts)
    #expect(inbox.prepareSignedIn(acceptedSignOut, accountKey: otherAccount, allowsSignOut: false) == .handled(.accepted))
    inbox.markReceiptsSent(inbox.unsentReceipts)

    // Out-of-order stale download and stale removal never promote to accepted in any state.
    let staleDownload = add("a", account: me, at: 15, deliveryId: "stale-dl")
    #expect(inbox.prepareSignedIn(staleDownload, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(inbox.outcome(for: staleDownload) == .ignored)
    let staleRemove = drop("a", account: me, at: 15, deliveryId: "stale-rm")
    #expect(inbox.receiveSignedOut(staleRemove) == .ignored)
    #expect(inbox.outcome(for: staleRemove) == .ignored)
    let staleSignOut = signOutCommand(account: me, at: 15, deliveryId: "stale-so")
    #expect(inbox.receiveSignedOut(staleSignOut) == .ignored)
    #expect(inbox.outcome(for: staleSignOut) == .ignored)

    // Wrong-account command declined while signed in to B replays ignored after switching to A.
    let wrongAccount = add("b", account: me, at: 30, deliveryId: "wrong-acct")
    #expect(inbox.prepareSignedIn(wrongAccount, accountKey: otherAccount, allowsSignOut: true) == .handled(.ignored))
    var restored = try roundTrip(inbox)
    #expect(restored.prepareSignedIn(wrongAccount, accountKey: me, allowsSignOut: true) == .handled(.ignored))
  }

  @Test func completesHeldDownloadsOnlyAfterDurableSuccessAndMarksDroppedHeldIgnored() throws {
    var inbox = PhoneInbox()
    let heldA = add("a", account: me, at: 10, deliveryId: "held-a")
    let heldB = add("b", account: me, at: 11, deliveryId: "held-b")
    let heldC = add("c", account: me, at: 12, deliveryId: "held-c")
    #expect(inbox.receiveSignedOut(heldA) == .held)
    #expect(inbox.receiveSignedOut(heldB) == .held)
    #expect(inbox.receiveSignedOut(heldC) == .held)

    // Replacement download while signed out drops the older held command as ignored.
    let newerA = add("a", account: me, at: 15, deliveryId: "held-a-2")
    #expect(inbox.receiveSignedOut(newerA) == .held)
    #expect(inbox.outcome(for: heldA) == .ignored)
    #expect(inbox.outcome(for: newerA) == .held)
    #expect(inbox.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "held-a", result: .ignored)))

    // Signed-out removal drops its held download as ignored and accepts the removal.
    let removeB = drop("b", account: me, at: 16, deliveryId: "rm-b")
    #expect(inbox.receiveSignedOut(removeB) == .accepted)
    #expect(inbox.outcome(for: heldB) == .ignored)
    #expect(inbox.outcome(for: removeB) == .accepted)
    inbox.markReceiptsSent(inbox.unsentReceipts)

    // Sign in to A: newerA and heldC remain pending until durable completion.
    let pending = inbox.downloadsForSignIn(accountKey: me)
    #expect(pending.pending == [heldC, newerA])
    #expect(pending.ignored.isEmpty)

    // Duplicate while still pending (e.g. after transient failure) stays held, not accepted.
    #expect(inbox.prepareSignedIn(newerA, accountKey: me, allowsSignOut: true) == .handled(.held))
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "held-a-2", result: .held)])

    // Durable completion transitions newerA from held to accepted (replacing unsent held receipt).
    inbox.completeHeld(newerA)
    #expect(inbox.waiting == [heldC])
    #expect(inbox.outcome(for: newerA) == .accepted)
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "held-a-2", result: .accepted)])
    inbox.markReceiptsSent(inbox.unsentReceipts)

    // A signed-in removal for heldC marks heldC ignored and the removal accepted atomically.
    let removeC = drop("c", account: me, at: 20, deliveryId: "rm-c")
    #expect(inbox.prepareSignedIn(removeC, accountKey: me, allowsSignOut: true) == .execute)
    inbox.completeSignedIn(removeC)
    #expect(inbox.waiting.isEmpty)
    #expect(inbox.outcome(for: heldC) == .ignored)
    #expect(inbox.outcome(for: removeC) == .accepted)
    #expect(inbox.unsentReceipts == [
      PhoneDeliveryReceipt(deliveryId: "held-c", result: .ignored),
      PhoneDeliveryReceipt(deliveryId: "rm-c", result: .accepted),
    ])

    // A signed-in signOut cancels remaining held downloads for that account as ignored.
    let heldForSignOut = add("e", account: me, at: 21, deliveryId: "held-e")
    #expect(inbox.receiveSignedOut(heldForSignOut) == .held)
    inbox.markReceiptsSent(inbox.unsentReceipts)
    let signOut = signOutCommand(account: me, at: 22, deliveryId: "so-e")
    #expect(inbox.prepareSignedIn(signOut, accountKey: me, allowsSignOut: true) == .execute)
    inbox.completeSignedIn(signOut)
    #expect(inbox.waiting.isEmpty)
    #expect(inbox.outcome(for: heldForSignOut) == .ignored)
    #expect(inbox.outcome(for: signOut) == .accepted)
    #expect(inbox.unsentReceipts == [
      PhoneDeliveryReceipt(deliveryId: "held-e", result: .ignored),
      PhoneDeliveryReceipt(deliveryId: "so-e", result: .accepted),
    ])

    // A failed signed-in command before completeSignedIn leaves no outcome or watermark behind.
    let transient = add("d", account: me, at: 25, deliveryId: "transient-d")
    #expect(inbox.prepareSignedIn(transient, accountKey: me, allowsSignOut: true) == .execute)
    #expect(inbox.outcome(for: transient) == nil)
    #expect(inbox.prepareSignedIn(transient, accountKey: me, allowsSignOut: true) == .execute)

    // Race: duplicate of a held download arrives while signed in to another account before downloadsForSignIn runs.
    let heldForB = add("x", account: otherAccount, at: 30, deliveryId: "held-other")
    #expect(inbox.receiveSignedOut(heldForB) == .held)
    #expect(inbox.prepareSignedIn(heldForB, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(inbox.waiting.isEmpty)
    #expect(inbox.outcome(for: heldForB) == .ignored)
    let restored = try roundTrip(inbox)
    #expect(restored.outcome(for: heldForB) == .ignored)
  }

  @Test func decodesLegacyInboxWithoutOutcomesOrUnsentReceipts() throws {
    let held = add("held-album", account: me, at: 10, deliveryId: "legacy-held")
    let heldData = try JSONEncoder().encode([held])
    let heldJSON = try #require(String(data: heldData, encoding: .utf8))
    let legacyJSON = """
    {"newest":{"\(me)|album:done-album":20,"\(me)|album:held-album":10},"waiting":\(heldJSON)}
    """
    var inbox = try JSONDecoder().decode(PhoneInbox.self, from: Data(legacyJSON.utf8))
    #expect(inbox.waiting == [held])
    #expect(inbox.unsentReceipts.isEmpty)
    #expect(inbox.outcome(for: held) == .held)

    // Unknown command colliding with legacy watermark is not falsely promoted to accepted.
    let unknown = add("done-album", account: me, at: 20, deliveryId: "legacy-unknown")
    #expect(inbox.prepareSignedIn(unknown, accountKey: me, allowsSignOut: true) == .handled(.ignored))
    #expect(inbox.outcome(for: unknown) == .ignored)

    // Legacy held download still transitions properly on sign-in to another account.
    let switched = inbox.downloadsForSignIn(accountKey: otherAccount)
    #expect(switched.ignored == [held])
    #expect(inbox.outcome(for: held) == .ignored)
    #expect(inbox.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "legacy-held", result: .ignored)))
  }

  @Test func enforcesBoundsOnOutcomesUnsentReceiptsAndEvictedHeldDownloads() throws {
    // 1. Outcomes and unsent receipts stay bounded to capacity, preserving unsent outcomes over sent ones.
    var inbox = PhoneInbox()
    let pinnedUnsent = add("pinned", account: me, at: 1, deliveryId: "d-pinned")
    #expect(inbox.prepareSignedIn(pinnedUnsent, accountKey: me, allowsSignOut: true) == .execute)
    inbox.completeSignedIn(pinnedUnsent)
    // Leave d-pinned unsent while filling capacity + 5 sent commands.
    for n in 0..<(PhoneInbox.capacity + 5) {
      let cmd = add("item-\(n)", account: me, at: Double(n + 2), deliveryId: "d-\(n)")
      #expect(inbox.prepareSignedIn(cmd, accountKey: me, allowsSignOut: true) == .execute)
      inbox.completeSignedIn(cmd)
      inbox.markReceiptsSent([PhoneDeliveryReceipt(deliveryId: "d-\(n)", result: .accepted)])
    }
    var restored = try roundTrip(inbox)
    #expect(restored.outcome(for: pinnedUnsent) == .accepted)
    #expect(restored.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "d-pinned", result: .accepted)])
    #expect(restored.outcome(for: add("item-0", account: me, at: 2, deliveryId: "d-0")) == nil)
    #expect(restored.outcome(for: add("item-\(PhoneInbox.capacity + 4)", account: me, at: Double(PhoneInbox.capacity + 6), deliveryId: "d-\(PhoneInbox.capacity + 4)")) == .accepted)

    // Unsent receipts never grow past capacity even without WCSession activation.
    var unsentInbox = PhoneInbox()
    for n in 0...(PhoneInbox.capacity + 10) {
      let cmd = add("u-\(n)", account: me, at: Double(n + 1), deliveryId: "u-\(n)")
      #expect(unsentInbox.prepareSignedIn(cmd, accountKey: me, allowsSignOut: true) == .execute)
      unsentInbox.completeSignedIn(cmd)
    }
    #expect(unsentInbox.unsentReceipts.count == PhoneInbox.capacity)
    #expect(unsentInbox.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "u-11", result: .accepted))
    #expect(unsentInbox.unsentReceipts.last == PhoneDeliveryReceipt(deliveryId: "u-\(PhoneInbox.capacity + 10)", result: .accepted))

    // 2. Evicting an overflowing held download marks it ignored and queues its ignored receipt.
    var heldInbox = PhoneInbox()
    let evicted = add("h-0", account: me, at: 1, deliveryId: "h-0")
    #expect(heldInbox.receiveSignedOut(evicted) == .held)
    heldInbox.markReceiptsSent(heldInbox.unsentReceipts)
    for n in 1...PhoneInbox.capacity {
      let cmd = add("h-\(n)", account: me, at: Double(n + 1), deliveryId: "h-\(n)")
      #expect(heldInbox.receiveSignedOut(cmd) == .held)
      heldInbox.markReceiptsSent(heldInbox.unsentReceipts)
    }
    #expect(heldInbox.waiting.count == PhoneInbox.capacity)
    #expect(heldInbox.outcome(for: evicted) == .ignored)
    // Verify the eviction itself queues an ignored receipt before the next send drains it.
    let evictedAgain = add("h-1", account: me, at: 2, deliveryId: "h-1")
    let trigger = add("h-extra", account: me, at: Double(PhoneInbox.capacity + 2), deliveryId: "h-extra")
    #expect(heldInbox.receiveSignedOut(trigger) == .held)
    #expect(heldInbox.outcome(for: evictedAgain) == .ignored)
    #expect(heldInbox.unsentReceipts == [
      PhoneDeliveryReceipt(deliveryId: "h-1", result: .ignored),
      PhoneDeliveryReceipt(deliveryId: "h-extra", result: .held),
    ])
    restored = try roundTrip(heldInbox)
    #expect(restored.outcome(for: evictedAgain) == .ignored)
    #expect(restored.prepareSignedIn(evictedAgain, accountKey: me, allowsSignOut: true) == .handled(.ignored))
  }

  @Test func droppingOtherAccountAtSignInSurvivesSignOutBeforeAsyncResume() throws {
    var inbox = PhoneInbox()
    let heldForA = add("album-a", account: me, at: 10, deliveryId: "held-a")
    let heldForB = add("album-b", account: otherAccount, at: 11, deliveryId: "held-b")
    #expect(inbox.receiveSignedOut(heldForA) == .held)
    #expect(inbox.receiveSignedOut(heldForB) == .held)

    // Synchronous sign-in cancellation for B drops A's held download while leaving B's for async resume.
    let signInB = inbox.downloadsForSignIn(accountKey: otherAccount)
    #expect(signInB.ignored == [heldForA])
    #expect(signInB.pending == [heldForB])
    #expect(inbox.waiting == [heldForB])
    #expect(inbox.outcome(for: heldForA) == .ignored)
    #expect(inbox.outcome(for: heldForB) == .held)
    #expect(inbox.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "held-a", result: .ignored)))

    // B signs out before async resumeHeldDownloads runs and before WCSession drains unsent receipts.
    var reloadedAfterBSignOut = try roundTrip(inbox)
    #expect(reloadedAfterBSignOut.waiting == [heldForB])
    #expect(reloadedAfterBSignOut.outcome(for: heldForA) == .ignored)
    #expect(reloadedAfterBSignOut.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "held-a", result: .ignored)))

    // When A signs back in later, A's cancelled download does not execute and B's unresumed held download is cancelled.
    let signInA = reloadedAfterBSignOut.downloadsForSignIn(accountKey: me)
    #expect(signInA.pending.isEmpty)
    #expect(signInA.ignored == [heldForB])
    #expect(reloadedAfterBSignOut.waiting.isEmpty)
    #expect(reloadedAfterBSignOut.prepareSignedIn(heldForA, accountKey: me, allowsSignOut: true) == .handled(.ignored))

    let reloadedAfterASignIn = try roundTrip(reloadedAfterBSignOut)
    #expect(reloadedAfterASignIn.waiting.isEmpty)
    #expect(reloadedAfterASignIn.outcome(for: heldForA) == .ignored)
    #expect(reloadedAfterASignIn.outcome(for: heldForB) == .ignored)
    #expect(reloadedAfterASignIn.unsentReceipts == [
      PhoneDeliveryReceipt(deliveryId: "held-a", result: .ignored),
      PhoneDeliveryReceipt(deliveryId: "held-b", result: .ignored),
    ])
  }

  @Test func evictsHeldReceiptsBeforeTerminalOutcomesUnderBackpressure() throws {
    // 1. A terminal ignored receipt survives 200 subsequent held receipts when WCSession is inactive.
    var inbox = PhoneInbox()
    let cancelledA = add("cancelled-a", account: me, at: 1, deliveryId: "cancelled-a")
    #expect(inbox.receiveSignedOut(cancelledA) == .held)
    let switched = inbox.downloadsForSignIn(accountKey: otherAccount)
    #expect(switched.ignored == [cancelledA])
    #expect(inbox.unsentReceipts == [PhoneDeliveryReceipt(deliveryId: "cancelled-a", result: .ignored)])

    for n in 0..<PhoneInbox.capacity {
      let held = add("bp-\(n)", account: otherAccount, at: Double(n + 2), deliveryId: "bp-\(n)")
      #expect(inbox.receiveSignedOut(held) == .held)
    }
    #expect(inbox.unsentReceipts.count == PhoneInbox.capacity)
    #expect(inbox.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "cancelled-a", result: .ignored))
    #expect(!inbox.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "bp-0", result: .held)))
    #expect(inbox.unsentReceipts.last == PhoneDeliveryReceipt(deliveryId: "bp-\(PhoneInbox.capacity - 1)", result: .held))
    #expect(inbox.outcome(for: cancelledA) == .ignored)

    var restored = try roundTrip(inbox)
    #expect(restored.unsentReceipts.count == PhoneInbox.capacity)
    #expect(restored.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "cancelled-a", result: .ignored))
    #expect(restored.outcome(for: cancelledA) == .ignored)
    #expect(restored.prepareSignedIn(cancelledA, accountKey: me, allowsSignOut: true) == .handled(.ignored))

    // 2. Waiting-queue overflow under backpressure preserves all evicted ignored receipts over newer held ones.
    var overflowInbox = PhoneInbox()
    for n in 0..<(PhoneInbox.capacity + 5) {
      let held = add("ov-\(n)", account: me, at: Double(n + 1), deliveryId: "ov-\(n)")
      #expect(overflowInbox.receiveSignedOut(held) == .held)
    }
    #expect(overflowInbox.waiting.count == PhoneInbox.capacity)
    #expect(overflowInbox.unsentReceipts.count == PhoneInbox.capacity)
    for n in 0..<5 {
      let evicted = add("ov-\(n)", account: me, at: Double(n + 1), deliveryId: "ov-\(n)")
      #expect(overflowInbox.outcome(for: evicted) == .ignored)
      #expect(overflowInbox.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "ov-\(n)", result: .ignored)))
    }
    let reloadedOverflow = try roundTrip(overflowInbox)
    #expect(reloadedOverflow.unsentReceipts.count == PhoneInbox.capacity)
    for n in 0..<5 {
      let evicted = add("ov-\(n)", account: me, at: Double(n + 1), deliveryId: "ov-\(n)")
      #expect(reloadedOverflow.outcome(for: evicted) == .ignored)
      #expect(reloadedOverflow.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "ov-\(n)", result: .ignored)))
    }

    // 3. When all capacity slots hold terminal receipts, a new held receipt evicts itself while a new terminal receipt evicts FIFO.
    var terminalFull = PhoneInbox()
    for n in 0..<PhoneInbox.capacity {
      let cmd = add("term-\(n)", account: me, at: Double(n + 1), deliveryId: "term-\(n)")
      #expect(terminalFull.prepareSignedIn(cmd, accountKey: me, allowsSignOut: true) == .execute)
      terminalFull.completeSignedIn(cmd)
    }
    let extraHeld = add("held-after-full", account: me, at: Double(PhoneInbox.capacity + 1), deliveryId: "held-after-full")
    #expect(terminalFull.receiveSignedOut(extraHeld) == .held)
    #expect(terminalFull.waiting == [extraHeld])
    #expect(terminalFull.outcome(for: extraHeld) == .held)
    #expect(terminalFull.unsentReceipts.count == PhoneInbox.capacity)
    #expect(terminalFull.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "term-0", result: .accepted))
    #expect(!terminalFull.unsentReceipts.contains(PhoneDeliveryReceipt(deliveryId: "held-after-full", result: .held)))

    let nextTerminal = add("term-next", account: me, at: Double(PhoneInbox.capacity + 2), deliveryId: "term-next")
    #expect(terminalFull.prepareSignedIn(nextTerminal, accountKey: me, allowsSignOut: true) == .execute)
    terminalFull.completeSignedIn(nextTerminal)
    #expect(terminalFull.unsentReceipts.count == PhoneInbox.capacity)
    #expect(terminalFull.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "term-1", result: .accepted))
    #expect(terminalFull.unsentReceipts.last == PhoneDeliveryReceipt(deliveryId: "term-next", result: .accepted))

    let reloadedTerminal = try roundTrip(terminalFull)
    #expect(reloadedTerminal.unsentReceipts.count == PhoneInbox.capacity)
    #expect(reloadedTerminal.unsentReceipts.first == PhoneDeliveryReceipt(deliveryId: "term-1", result: .accepted))
    #expect(reloadedTerminal.unsentReceipts.last == PhoneDeliveryReceipt(deliveryId: "term-next", result: .accepted))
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
