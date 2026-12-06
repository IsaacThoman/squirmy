import Testing
@testable import SquirmyKit

struct DownloadRevisionsTests {
  @Test(arguments: [DownloadKind.playlist, .liked])
  func aRemovedCollectionCannotBeReinsertedByAnEarlierRead(kind: DownloadKind) {
    var revisions = DownloadRevisions()
    let id = DownloadCollection.id(kind, "saved")
    let reading = revisions.begin(id)
    _ = revisions.begin(id) // Removal
    #expect(!revisions.isCurrent(reading))
    let requestedAgain = revisions.begin(id)
    #expect(!revisions.isCurrent(reading))
    #expect(revisions.isCurrent(requestedAgain))
  }

  @Test func accountChangeAndRemoveAllInvalidateEveryOutstandingRead() {
    var revisions = DownloadRevisions()
    let playlist = revisions.begin("playlist:1")
    let liked = revisions.begin("liked:liked")
    let account = revisions.account
    revisions.invalidateAll()
    #expect(revisions.account == account)
    #expect(!revisions.isCurrent(playlist))
    #expect(!revisions.isCurrent(liked))
    let next = revisions.begin("playlist:1")
    revisions.reset()
    #expect(revisions.account != account)
    #expect(!revisions.isCurrent(next))
  }

  @Test func anUnrelatedEditDoesNotCancelARead() {
    var revisions = DownloadRevisions()
    let read = revisions.begin("playlist:1")
    _ = revisions.begin("playlist:2")
    #expect(revisions.isCurrent(read))
  }

  @Test func reservesSpaceForCurrentDownloadsAndForTheIndex() {
    #expect(downloadFits(bytes: 6_000_000, free: 24_000_000, incoming: [2_000_000]))
    #expect(!downloadFits(bytes: 6_000_001, free: 24_000_000, incoming: [2_000_000]))
    #expect(!downloadFits(bytes: 0, free: 15_000_000, incoming: []))
    #expect(!downloadFits(bytes: 1, free: 24_000_000, incoming: [.max, .max]))
  }
}
