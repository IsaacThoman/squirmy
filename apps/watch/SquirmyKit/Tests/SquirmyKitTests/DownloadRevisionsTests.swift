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

  @Test func estimatesWhatADownloadTakesFromItsLengthAndQuality() {
    // An hour of AAC 256 is about 115 MB, of MP3 192 about 86 MB; an original is lossless and several times more.
    #expect(estimatedDownloadBytes(durationMs: 3_600_000, quality: .high) == 115_200_000)
    #expect(estimatedDownloadBytes(durationMs: 3_600_000, quality: .dataSaver) == 86_400_000)
    #expect(estimatedDownloadBytes(durationMs: 3_600_000, quality: .original) > 3 * estimatedDownloadBytes(durationMs: 3_600_000, quality: .high))
    #expect(estimatedDownloadBytes(durationMs: -5, quality: .high) == 0)
  }

  @Test func saysWhichListsAreAnotherContextThanTheSessionsOwn() {
    let album = PlaybackContext(type: .album, id: "a", title: "A")
    #expect(!PlaybackContext.isOther(album, than: PlaybackContext(type: .album, id: "a", title: "Renamed")))
    #expect(PlaybackContext.isOther(album, than: PlaybackContext(type: .album, id: "b", title: "B")))
    #expect(PlaybackContext.isOther(album, than: PlaybackContext(type: .liked, id: nil, title: "Liked Songs")))
    #expect(PlaybackContext.isOther(.liked, than: nil))
    #expect(!PlaybackContext.isOther(.liked, than: .liked))
    // A list without a context is never another one.
    #expect(!PlaybackContext.isOther(nil, than: album))
  }
}
